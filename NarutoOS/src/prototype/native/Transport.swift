import Foundation
import Darwin
import CryptoKit

enum ProtoError: Error { case failure(String) }
let protocolVersion = 1
func json(_ value: Any) throws -> Data { try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) }
func socketPath(_ root: String) -> String {
    let hash = SHA256.hash(data: Data(root.utf8)).map { String(format: "%02x", $0) }.joined().prefix(16)
    return "/tmp/naruto-c-\(getuid())-\(hash).sock"
}
func address(_ path: String) -> sockaddr_un {
    var value = sockaddr_un(); value.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &value.sun_path) { bytes in
        for (i, byte) in path.utf8.enumerated() { bytes[i] = byte }
        bytes[path.utf8.count] = 0
    }
    return value
}
// One UTF-8 JSON frame per connection. The trailing LF is part of the budget.
// The Swift and Node integration probes compare these values across runtimes.
let requestFrameLimit = 256 * 1024
let responseFrameLimit = 8 * 1024 * 1024
private let chunkSize = 16 * 1024

func configureSocket(_ fd: Int32, seconds: Int) throws {
    var timeout = timeval(tv_sec: seconds, tv_usec: 0)
    var enabled: Int32 = 1
    guard setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &enabled, socklen_t(MemoryLayout<Int32>.size)) == 0,
          setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size)) == 0,
          setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size)) == 0
    else { throw ProtoError.failure(msg("error.coreClosed")) }
}

func connectSocket(_ root: String) throws -> Int32 {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { throw ProtoError.failure(msg("error.coreClosed")) }
    do { try configureSocket(fd, seconds: 3) } catch { close(fd); throw error }
    var addr = address(socketPath(root))
    let result = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
    guard result == 0 else {
        let code = errno
        close(fd)
        throw ProtoError.failure(msg(code == ENOENT || code == ECONNREFUSED ? "error.coreDisconnected" : "error.coreClosed"))
    }
    return fd
}

func readLine(_ fd: Int32, limit: Int = requestFrameLimit) throws -> Data {
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: chunkSize)
    let deadline = DispatchTime.now() + (limit == requestFrameLimit ? 2 : 3)
    while data.count < limit {
        guard DispatchTime.now() < deadline else { throw ProtoError.failure(msg("error.coreTimeout")) }
        let n = Darwin.read(fd, &buffer, min(chunkSize, limit - data.count))
        guard DispatchTime.now() < deadline else { throw ProtoError.failure(msg("error.coreTimeout")) }
        if n < 0 && errno == EINTR { continue }
        if n < 0 && errno == EAGAIN { throw ProtoError.failure(msg("error.coreTimeout")) }
        guard n > 0 else { throw ProtoError.failure(msg(data.isEmpty ? "error.coreClosed" : "ui.invalid_response")) }
        let chunk = buffer.prefix(n)
        if let end = chunk.firstIndex(of: 10) {
            data.append(contentsOf: chunk[..<end])
            // JSONSerialization also accepts UTF-16/32. Only UTF-8 is on the wire.
            guard !data.contains(0), String(data: data, encoding: .utf8) != nil else {
                throw ProtoError.failure(msg("ui.invalid_response"))
            }
            return data
        }
        data.append(contentsOf: chunk)
    }
    throw ProtoError.failure(msg("ui.message_too_large"))
}

func checkResponseCapacity(_ value: [String:Any], limit: Int = responseFrameLimit) throws {
    guard try json(["ok":true, "value":value]).count < limit else { throw ProtoError.failure(msg("ui.message_too_large")) }
}

private func frame(_ value: Any, limit: Int) throws -> Data {
    var data = try json(value)
    guard data.count < limit else { throw ProtoError.failure(msg("ui.message_too_large")) }
    data.append(10)
    return data
}

private func sendFrame(_ fd: Int32, _ data: Data) throws {
    let deadline = DispatchTime.now() + 3
    try data.withUnsafeBytes { bytes in
        var offset = 0
        while offset < bytes.count {
            guard DispatchTime.now() < deadline else { throw ProtoError.failure(msg("error.coreTimeout")) }
            let n = Darwin.write(fd, bytes.baseAddress!.advanced(by:offset), bytes.count - offset)
            guard DispatchTime.now() < deadline else { throw ProtoError.failure(msg("error.coreTimeout")) }
            if n < 0 && errno == EINTR { continue }
            if n < 0 && errno == EAGAIN { throw ProtoError.failure(msg("error.coreTimeout")) }
            guard n > 0 else { throw ProtoError.failure(msg("ui.send_failed")) }
            offset += n
        }
    }
}

func writeLine(_ fd: Int32, _ value: Any, limit: Int = requestFrameLimit) throws {
    try sendFrame(fd, frame(value, limit:limit))
}

func rpc(_ root: String, _ role: String, _ token: String, _ command: String, _ payload: [String:Any] = [:]) throws -> [String:Any] {
    try rpcWithFrame(root, role, token, command, payload).value
}

// Keep the validated frame for byte-for-byte comparison. Only the decoded
// value may be serialized into a WebKit script.
func rpcWithFrame(_ root: String, _ role: String, _ token: String, _ command: String,
                  _ payload: [String:Any]) throws -> (value: [String:Any], frame: Data) {
    let request = try frame(["v":protocolVersion,"role":role,"token":token,"command":command,
                             "payload":payload,"responseLimit":responseFrameLimit], limit:requestFrameLimit)
    let fd = try connectSocket(root); defer { close(fd) }
    try sendFrame(fd, request)
    let bytes = try readLine(fd, limit:responseFrameLimit)
    guard let response = (try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any],
          let ok = response["ok"] as? NSNumber, CFGetTypeID(ok) == CFBooleanGetTypeID() else {
        throw ProtoError.failure(msg("ui.invalid_response"))
    }
    guard ok.boolValue else {
        let detail = response["messageRef"] as? String ?? response["message"] as? String ?? msg("ui.request_was_not_accepted")
        // Only connect(2) may authorize a replacement Core.
        throw ProtoError.failure(messageCode(detail) == "error.coreDisconnected" ? msg("ui.request_was_not_accepted") : detail)
    }
    guard let value = response["value"] as? [String:Any] else { throw ProtoError.failure(msg("ui.invalid_response")) }
    return (value, bytes)
}
@_silgen_name("proc_pidpath")
private func c_proc_pidpath(_ pid: Int32, _ buffer: UnsafeMutableRawPointer?, _ buffersize: UInt32) -> Int32

func processExecutablePath(_ pid: Int32) -> String? {
    guard pid > 1 else { return nil }
    var buffer = [UInt8](repeating: 0, count: 4096)
    let length = c_proc_pidpath(pid, &buffer, UInt32(buffer.count))
    guard length > 0 else { return nil }
    return String(cString: buffer)
}

func alive(_ pid: Int32) -> Bool { pid > 1 && kill(pid, 0) == 0 }
func roleLock(_ root: String, _ role: String) throws -> Int32 {
    let file = root + "/\(role).lock"
    let fd = open(file, O_CREAT | O_RDWR, mode_t(0o600))
    guard fd >= 0, flock(fd, LOCK_EX | LOCK_NB) == 0 else { if fd >= 0 { close(fd) }; throw ProtoError.failure(msg("ui.this_role_is_already_running")) }
    _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
    return fd
}
func atomic(_ object: Any, _ file: String) throws {
    try json(object).write(to: URL(fileURLWithPath:file), options:.atomic)
    chmod(file, 0o600)
}

func defaultPackagedRoot() -> String {
    FileManager.default.homeDirectoryForCurrentUser.path + "/Library/Application Support/Naruto OS C/data"
}
func packagedLocationFile() -> String {
    FileManager.default.homeDirectoryForCurrentUser.path + "/Library/Application Support/Naruto OS C/data-location.json"
}
func runtimeRootAllowed(_ root:String,_ project:String,_ env:[String:String]) -> Bool {
    if root.hasPrefix(project + "/.test-artifacts/native-core-") { return true }
    if env["NARUTO_C_DEV_REAL"] == "1" && env["NARUTO_C_FIXTURE"] != "1",
       let data=try? Data(contentsOf:URL(fileURLWithPath:packagedLocationFile())),
       let value=try? JSONSerialization.jsonObject(with:data) as? [String:Any],
       value["root"] as? String == root,
       FileManager.default.fileExists(atPath:root+"/management.json") { return true }
    guard env["NARUTO_C_PACKAGED"] == "1" else { return false }
    if env["NARUTO_C_FIXTURE"] == "1" {
        guard URL(fileURLWithPath:root).lastPathComponent.hasPrefix("native-core-package-check-"),URL(fileURLWithPath:root).deletingLastPathComponent().lastPathComponent==".test-artifacts",
              let data=try? Data(contentsOf:URL(fileURLWithPath:root+"/package-fixture.json")),let value=try? JSONSerialization.jsonObject(with:data) as? [String:Bool],value["fixture"]==true else {return false}
        return true
    }
    guard let data=try? Data(contentsOf:URL(fileURLWithPath:packagedLocationFile())),
          let value=try? JSONSerialization.jsonObject(with:data) as? [String:Any],
          value["root"] as? String == root else { return false }
    return true
}
