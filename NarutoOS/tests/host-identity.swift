import Foundation
import Darwin

@main struct HostIdentityCheck {
    static func checkTemporaryHost(in directory: URL) throws {
        let file = directory.appendingPathComponent("游戏 Host-" + UUID().uuidString)
        try FileManager.default.copyItem(at: URL(fileURLWithPath: "/bin/cat"), to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let process = Process(), input = Pipe()
        process.executableURL = file
        process.standardInput = input
        try process.run()
        defer {
            input.fileHandleForWriting.closeFile()
            process.waitUntilExit()
        }
        let pid = process.processIdentifier
        var owner = HostAuthority(executable: file.path)
        owner.spawned(process)
        precondition(owner.signal(0, pid: pid, instance: ""))
        precondition(owner.register(pid: pid, instance: "test", expected: "", peer: nil))
        var recovered = HostAuthority(executable: file.resolvingSymlinksInPath().path)
        precondition(recovered.register(pid: pid, instance: "test", expected: "test", peer: pid))
        precondition(recovered.signal(0, pid: pid, instance: "test"))
        var wrong = HostAuthority(executable: "/bin/cat")
        precondition(!wrong.register(pid: pid, instance: "test", expected: "test", peer: pid))
    }

    static func main() throws {
        try checkTemporaryHost(in: URL(fileURLWithPath: "/private/tmp"))
        try checkTemporaryHost(in: FileManager.default.temporaryDirectory)
        let missing = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        var unknown = HostAuthority(executable: missing)
        let unverifiable = HostIdentity(pid: 501, executable: missing, seconds: 600, microseconds: 2)
        precondition(!unknown.register(pid: 501, instance: "test", expected: "", peer: 501, read: { _ in unverifiable }))
        var authority = HostAuthority(executable: "/bin/sh")
        let host = HostIdentity(pid: 501, executable: authority.executable, seconds: 600, microseconds: 2)
        let reused = HostIdentity(pid: 501, executable: host.executable, seconds: 600, microseconds: 3)
        let other = HostIdentity(pid: 501, executable: "/bin/ls", seconds: 600, microseconds: 2)
        var signals = [Int32]()
        func send(_ pid: Int32, _ signal: Int32) -> Int32 {
            precondition(pid == 501)
            signals.append(signal)
            return 0
        }
        func attempt(_ current: HostIdentity?, _ instance: String = "saved") {
            for signal in [SIGTERM, SIGUSR2] {
                _ = authority.signal(signal, pid:501, instance:instance, read:{ _ in current }, send:send)
            }
        }
        attempt(host)
        for (peer, instance, current) in [(502,"saved",host), (501,"stale",host), (501,"saved",other)] {
            precondition(!authority.register(pid:501, instance:instance, expected:"saved", peer:Int32(peer), read:{ _ in current }))
            attempt(current)
        }
        precondition(authority.register(pid:501, instance:"saved", expected:"saved", peer:501, read:{ _ in host }))
        attempt(nil)
        attempt(other)
        attempt(reused)
        attempt(host, "other")
        precondition(signals.isEmpty)
        attempt(host)
        precondition(signals == [SIGTERM, SIGUSR2])
        precondition(HostIdentity.read(getpid()) != nil)
        print("PASS host identity, reconnect, process reuse, signal routing")
    }
}
