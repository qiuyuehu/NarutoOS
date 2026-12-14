import Foundation
import Darwin

struct HostIdentity: Equatable {
    let pid: Int32
    let executable: String
    let seconds: Int
    let microseconds: Int32

    static func read(_ pid: Int32) -> HostIdentity? {
        guard pid > 1, let path = processExecutablePath(pid) else { return nil }
        var query = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.size
        guard sysctl(&query, 4, &info, &size, nil, 0) == 0,
              size == MemoryLayout<kinfo_proc>.size, info.kp_proc.p_pid == pid,
              info.kp_eproc.e_ucred.cr_uid == getuid() else { return nil }
        let start = info.kp_proc.p_un.__p_starttime
        guard start.tv_sec > 0 else { return nil }
        return HostIdentity(pid: pid, executable: path, seconds: start.tv_sec, microseconds: start.tv_usec)
    }

    static func peerPID(_ socket: Int32) -> Int32? {
        var pid: Int32 = 0
        var size = socklen_t(MemoryLayout<Int32>.size)
        guard getsockopt(socket, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) == 0 else { return nil }
        return pid
    }
}

// Disk state is only a reservation. A newly spawned child may receive the
// update signal before its first poll. Reconnection needs a matching peer.
struct HostAuthority {
    private var identity: HostIdentity?
    private var instance = ""
    private var child: Process?
    let executable: String
    private let kernelPath: String?

    init(executable: String) {
        self.executable = executable
        // proc_pidpath keeps /private. Foundation can shorten /private/var to /var.
        // Resolve only the configured path, never reinterpret a running process's path.
        kernelPath = realpath(executable, nil).flatMap { path in
            defer { free(path) }
            return String(validatingUTF8: path)
        }
    }

    mutating func spawned(_ process: Process) {
        child = process
        let initial = HostIdentity.read(process.processIdentifier)
        // A wrapper may still be executing before exec replaces its image.
        identity = initial?.executable == kernelPath ? initial : nil
        instance = ""
    }

    mutating func register(pid: Int32, instance: String, expected: String, peer: Int32?,
                           read: (Int32) -> HostIdentity? = HostIdentity.read) -> Bool {
        guard !instance.isEmpty, expected.isEmpty || instance == expected else { return false }
        if let child = child {
            guard child.processIdentifier == pid, child.isRunning else { return false }
        } else {
            guard peer == pid else { return false }
        }
        guard let current = read(pid), current.executable == kernelPath,
              identity == nil || identity == current else { return false }
        identity = current
        self.instance = instance
        return true
    }

    func signal(_ signal: Int32, pid: Int32, instance: String,
                read: (Int32) -> HostIdentity? = HostIdentity.read,
                send: (Int32, Int32) -> Int32 = Darwin.kill) -> Bool {
        guard let identity = identity, identity.pid == pid, identity.executable == kernelPath,
              self.instance == instance, child?.isRunning ?? !instance.isEmpty,
              read(pid) == identity else { return false }
        return send(pid, signal) == 0
    }
}
