import Foundation
import Darwin

// Without a game Host, ask the existing helper for names only. Authorisation
// can take a minute. Core must keep serving the other accounts meanwhile.
final class LoginSlotLookup {
    private let finished = DispatchGroup()
    private var names: [String]?
    private var completed = Date.distantPast

    init(project: String, root: String) {
        finished.enter()
        DispatchQueue.global(qos: .userInitiated).async {
            self.names = try? Self.readNames(project, root)
            self.completed = Date()
            self.finished.leave()
        }
    }

    var pending: Bool { finished.wait(timeout: .now()) == .timedOut }
    var expired: Bool { !pending && Date().timeIntervalSince(completed) > 10 }

    func result() throws -> [String] {
        guard !pending else { throw ProtoError.failure(msg("error.slotsPending")) }
        guard let names = names else { throw ProtoError.failure(msg("error.slotsUnavailable")) }
        return names
    }

    private static func readNames(_ project: String, _ root: String) throws -> [String]? {
        let process = Process(), input = Pipe(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: project + "/dist/native/keychain")
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        let service = "cn.youye.naruto-os.test.sessions.native-core." + URL(fileURLWithPath:root).lastPathComponent
        let request = try json(["action":"list-partitions", "service":service])
        try process.run()
        let timeout = DispatchWorkItem { if process.isRunning { process.terminate() } }
        DispatchQueue.global().asyncAfter(deadline:.now() + 60, execute:timeout)
        defer { timeout.cancel() }
        try input.fileHandleForWriting.write(contentsOf:request)
        try input.fileHandleForWriting.close()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0,
              let response = try JSONSerialization.jsonObject(with:data) as? [String:Any],
              response["ok"] as? Bool == true, let value = response["value"] as? String else { return nil }
        return try JSONDecoder().decode([String].self, from:Data(value.utf8))
    }
}

enum LoginSlots {
    static let maximum = 9_007_199_254_740_991

    // Check each component below Core's verified root without following links.
    private static func hasDirectory(_ path: String) throws -> Bool {
        var info = stat()
        guard lstat(path, &info) == 0 else {
            if errno == ENOENT { return false }
            throw ProtoError.failure(msg("error.slotsUnavailable"))
        }
        guard info.st_uid == getuid(), info.st_mode & mode_t(S_IFMT) == mode_t(S_IFDIR) else {
            throw ProtoError.failure(msg("error.slotsUnavailable"))
        }
        return true
    }

    // Recheck disk at allocation, including when the Host's last scan was empty.
    static func disk(_ root: String) throws -> [String] {
        let host = root + "/host", directory = host + "/Partitions"
        guard try hasDirectory(host), try hasDirectory(directory) else { return [] }
        guard let entries = try? FileManager.default.contentsOfDirectory(atPath:directory) else {
            throw ProtoError.failure(msg("error.slotsUnavailable"))
        }
        return try entries.compactMap { name in
            guard name.range(of:"^naruto-(br|cn)-[1-9][0-9]*$", options:.regularExpression) != nil else { return nil }
            guard try hasDirectory(directory + "/" + name) else {
                throw ProtoError.failure(msg("error.slotsUnavailable"))
            }
            return "persist:" + name
        }
    }

    static func historical(_ partitions: [String], profiles: [[String:Any]], deleted: [String]) throws -> [[String:Any]] {
        var known = Set(profiles.compactMap { $0["id"] as? String } + deleted)
        var additions = [[String:Any]]()
        for name in partitions {
            guard name.hasPrefix("persist:naruto-") else { throw ProtoError.failure(msg("error.slotsUnavailable")) }
            let id = String(name.dropFirst("persist:naruto-".count))
            if !known.insert(id).inserted { continue }
            let region = String(id.prefix(2))
            guard ["br","cn"].contains(region), let slot = Int(id.dropFirst(3)),
                  slot > 0, slot <= maximum, id == "\(region)-\(slot)" else {
                throw ProtoError.failure(msg("error.slotsUnavailable"))
            }
            additions.append(["id":id, "region":region, "slot":slot, "generation":1,
                              "name":"历史登录槽位\(slot)", "serverNote":""])
        }
        return additions
    }
}
