import Foundation
import Darwin

@main struct HostIdentityCheck {
    static func main() {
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
