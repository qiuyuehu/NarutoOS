import Foundation
import Darwin
import CryptoKit

// Run each RPC in a fresh client so that peak RSS belongs to one scenario.
@main struct TransportProbe {
    static func main() throws {
        signal(SIGPIPE, SIG_IGN)
        let root = ProcessInfo.processInfo.environment["NARUTO_C_ROOT"]!
        let payload = ["label": "隔离𠮷", "padding": String(repeating: "x", count: Int(CommandLine.arguments[1])!)]
        var result: [String: Any] = ["requestLimit": requestFrameLimit, "responseLimit": responseFrameLimit]
        let start = DispatchTime.now().uptimeNanoseconds
        do {
            let reply = try rpc(root, "center", "synthetic", "snapshot", payload)
            result["elapsedMs"] = Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000
            result["ok"] = true
            if let text = reply["text"] as? String {
                let bytes = Data(text.utf8)
                result["length"] = bytes.count
                result["digest"] = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
            }
        } catch ProtoError.failure(let detail) {
            result["elapsedMs"] = Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000
            result["ok"] = false
            result["code"] = messageCode(detail)
        }
        var usage = rusage()
        // Darwin reports ru_maxrss in bytes. Includes decoding and digest verification.
        guard getrusage(RUSAGE_SELF, &usage) == 0 else { exit(2) }
        result["peakKiB"] = usage.ru_maxrss / 1024
        print(String(decoding: try json(result), as: UTF8.self))
    }
}
