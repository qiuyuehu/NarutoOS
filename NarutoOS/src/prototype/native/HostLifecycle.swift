import Foundation
import Darwin

// A persisted PID reserves a position only. HostAuthority must independently
// establish peer and process identity before Core can send a signal.
struct HostReservation {
    let pid: Int32
    let instance: String
    let cacheOnly: Bool

    init(pid: Int32 = 0, instance: String = "", cacheOnly: Bool = false) {
        self.pid = pid
        self.instance = instance
        self.cacheOnly = cacheOnly
    }

    init(_ state: CoreRecord) {
        let pid = state["hostPID"] as? Int32 ?? 0
        if alive(pid) {
            self.init(pid: pid, instance: state["hostInstance"] as? String ?? "", cacheOnly: state["cacheOnlyHost"] as? Bool == true)
        } else { self.init() }
    }

    func encode(into state: inout CoreRecord) {
        state["hostPID"] = pid
        state["hostInstance"] = instance
        state["cacheOnlyHost"] = cacheOnly
    }
}

final class HostLifecycle {
    private let core: CoreState
    private let spawn: (Bool) throws -> Process
    private let log: (String, String) -> Void
    private var authority: HostAuthority
    private var watchdogReported = false
    private var watchdogSent = false
    private var lastSeen = Date()
    private var lastSpawn = Date.distantPast
    private var retired = HostReservation()
    private var cacheLeaving = false
    private var cacheIdleSince = Date()
    private var cache = GameCacheOperations()
    private var activeClears = Set<String>()

    private(set) var reservation: HostReservation
    private(set) var reconciling: Bool
    private(set) var stopping = false
    private(set) var runtime = CoreRecord()
    private(set) var updating = false
    private(set) var handoff = CoreRecord()

    var pid: Int32 { reservation.pid }
    var instance: String { reservation.instance }
    var cacheOnly: Bool { reservation.cacheOnly }
    var retiring: Bool { alive(retired.pid) }
    var cacheSnapshot: [CoreRecord] { cache.snapshot() }
    var hasCacheWork: Bool { cache.hasWork }

    init(core: CoreState, executable: String, spawn: @escaping (Bool) throws -> Process,
         log: @escaping (String, String) -> Void) {
        self.core = core
        self.spawn = spawn
        self.log = log
        authority = HostAuthority(executable: executable)
        reservation = core.initialHost
        reconciling = reservation.pid != 0
    }

    func recover() throws {
        if alive(pid) {
            try core.saveHost(reservation)
        } else {
            // A crash can leave pending work even without a recorded PID.
            try release(closing: false)
        }
    }

    private func release(closing: Bool) throws {
        // Cache-only Hosts never own game tasks. New launches can wait for the
        // next normal Host. Keep the current reservation if either write fails.
        let empty = HostReservation()
        do { try core.saveHost(empty, interrupt: !cacheOnly) }
        catch {
            if closing { stopping = true }
            throw error
        }
        if closing {
            retired = reservation
        } else if pid != 0 {
            cache.hostExited(instance, failWaiting: cacheOnly && !cacheLeaving && instance.isEmpty)
            activeClears.removeAll()
        }
        reservation = empty
        cacheLeaving = false
        runtime = [:]
        reconciling = false
        stopping = false
        authority = HostAuthority(executable: authority.executable)
    }

    func reconcile() throws {
        if retired.pid != 0 && !retiring {
            cache.hostExited(retired.instance, failWaiting: false)
            activeClears.removeAll()
            retired = HostReservation()
        }
        if pid != 0 && !alive(pid) { try release(closing: false) }
    }

    func ensure() throws {
        guard !updating, !retiring else { return }
        if pid != 0 {
            if alive(pid) { return }
            try reconcile()
        }
        let needsGame = core.current.gameHostNeeded
        guard needsGame || cache.hasWork, Date().timeIntervalSince(lastSpawn) > 2 else { return }
        let process = try spawn(!needsGame)
        if needsGame { core.slots.reset() }
        authority.spawned(process)
        watchdogReported = false
        watchdogSent = false
        reservation = HostReservation(pid: process.processIdentifier, cacheOnly: !needsGame)
        lastSpawn = Date()
        lastSeen = Date()
        cacheLeaving = false
        cacheIdleSince = Date()
        runtime = cacheOnly ? ["cacheOnly": true] : [:]
        log("host-spawn", "pid=\(pid) cacheOnly=\(cacheOnly)")
        try core.saveHost(reservation)
    }

    func tick() throws {
        try reconcile()
        cache.expireWaiting()
        guard alive(pid) else {
            if core.current.gameHostNeeded || cache.hasWork {
                do { try ensure() }
                catch { cache.hostExited("", failWaiting: true) }
            }
            return
        }
        let elapsed = Date().timeIntervalSince(lastSeen)
        guard !updating, !stopping, !watchdogSent, elapsed > (instance.isEmpty ? 30 : 10) else { return }
        watchdogSent = authority.signal(SIGTERM, pid: pid, instance: instance)
        guard watchdogSent || !watchdogReported else { return }
        watchdogReported = true
        log(watchdogSent ? "host-kill" : "host-await-reconnect", "pid=\(pid) stale=\(Int(elapsed))s")
    }

    // A long Keychain authorization or response cannot count as missed polls.
    func requestFinished(started: Date) {
        let elapsed = Date().timeIntervalSince(started)
        guard elapsed > 1 else { return }
        lastSeen = lastSeen < started ? lastSeen.addingTimeInterval(elapsed) : Date()
    }

    func checkLaunch() throws {
        guard !updating else { throw ProtoError.failure(msg("update.in_progress")) }
        guard !stopping else { throw ProtoError.failure(msg("error.hostStopping")) }
        guard !reconciling else { throw ProtoError.failure(msg("ui.host_identity_or_window_is_not_ready")) }
    }

    func cacheIsClearing(_ id: String) -> Bool { cache.isClearing(id) || activeClears.contains(id) }

    private func requireIdle(_ id: String) throws {
        guard !cacheIsClearing(id) else { throw ProtoError.failure(msg("ui.game_cache_cleaning_in_progress")) }
        guard !reconciling, !core.current.batches.busy(id)
        else { throw ProtoError.failure(msg("ui.this_profile_has_game_login_or_queued")) }
    }

    func checkDeletion(_ id: String) throws {
        guard !stopping else { throw ProtoError.failure(msg("error.hostStopping")) }
        guard !updating else { throw ProtoError.failure(msg("update.in_progress")) }
        try requireIdle(id)
    }

    func beginDeletion(_ id: String) throws {
        cache.forget(id)
        try ensure()
    }

    func cacheRequest(_ request: CoreRequest, snapshot: CoreSnapshot) throws -> CoreRecord {
        guard !updating else { throw ProtoError.failure(msg("update.in_progress")) }
        guard !stopping else { throw ProtoError.failure(msg("error.hostStopping")) }
        let previous = cache, catalog = core.current.catalog
        if request.command == .cacheClear {
            guard let id = request.payload["id"] as? String, let profile = catalog.profile(id)
            else { throw ProtoError.failure(msg("ui.profile_no_longer_exists")) }
            try requireIdle(id)
            guard profile["deleting"] as? Bool != true else { throw ProtoError.failure(msg("ui.this_profile_has_game_login_or_queued")) }
            guard let login = managementBoolean(request.payload["clearLoginSession"] ?? false)
            else { throw ProtoError.failure(msg("ui.game_cache_operation_failed")) }
            cache.enqueue(profile, .clear, clearLoginSession: login)
        } else {
            for profile in catalog.profiles where profile["deleting"] as? Bool != true { cache.enqueue(profile, .query) }
        }
        do { try checkResponseCapacity(snapshot(core.current), limit: request.replyLimit) }
        catch { cache = previous; throw error }
        do { try ensure() }
        catch { cache.hostExited("", failWaiting: true) }
        return snapshot(core.current)
    }

    func discoveryFailed() { runtime["slotDiscovery"] = "failed" }

    private func register(_ poll: HostPoll, peer: Int32?) throws {
        guard alive(poll.pid), poll.pid != retired.pid, poll.pid == pid || (pid == 0 && !poll.cacheOnly),
              poll.cacheOnly == cacheOnly else { throw ProtoError.failure("host-identity") }
        if !instance.isEmpty && instance != poll.instance { throw ProtoError.failure(msg("error.staleHost")) }
        if !cacheOnly && instance.isEmpty && !poll.windowShown { throw ProtoError.failure("host-window-not-ready") }
        guard authority.register(pid: poll.pid, instance: poll.instance, expected: instance, peer: peer)
        else { throw ProtoError.failure(msg("ui.host_identity_or_window_is_not_ready")) }
        watchdogReported = false
        watchdogSent = false
        reservation = HostReservation(pid: poll.pid, instance: poll.instance, cacheOnly: cacheOnly)
        reconciling = false
        lastSeen = Date()
        stopping = !cacheOnly && poll.stopping
        if !stopping { runtime = poll.runtime }
        runtime["cacheOnly"] = cacheOnly
        activeClears = poll.activeClears
    }

    func poll(_ poll: HostPoll, peer: Int32?, snapshot: CoreSnapshot) throws -> CoreRecord {
        try register(poll, peer: peer)
        let accept = !stopping && !updating
        let transfer = cacheOnly && core.current.gameHostNeeded
        var nextCache = cache
        if let results = poll.cacheResults { nextCache.finish(results, from: instance) }
        let jobs = poll.cacheResults == nil || cacheLeaving || stopping ? [] :
            nextCache.dispatch(to: instance, allowNew: accept && !transfer)
        if cacheOnly {
            try core.saveHost(reservation)
            cache = nextCache
            let busy = !jobs.isEmpty || !activeClears.isEmpty
            if busy { cacheIdleSince = Date() }
            if !busy && (transfer || (!cache.hasWork && Date().timeIntervalSince(cacheIdleSince) > 8)) { cacheLeaving = true }
            return ["cacheJobs": jobs, "openGameHost": cacheLeaving]
        }
        let acks = try core.apply(poll, host: self, snapshot: snapshot)
        cache = nextCache
        let saved = core.current
        return HostPollReply(tasks: accept ? saved.batches.work(saved.catalog) : [], acks: acks,
                             profiles: saved.catalog.profiles, preferences: saved.preferences, revision: saved.revision,
                             deletions: accept ? saved.catalog.deletions : [], discoverSlots: accept && core.slots.takeRetry(),
                             cacheJobs: jobs).payload
    }

    private func requireOwner(_ payload: CoreRecord) throws {
        guard !reconciling, !instance.isEmpty, payload["instance"] as? String == instance
        else { throw ProtoError.failure(msg("ui.stale_exit_request")) }
    }

    func closed(_ payload: CoreRecord) throws {
        try requireOwner(payload)
        guard !cacheOnly else { throw ProtoError.failure(msg("ui.stale_exit_request")) }
        try release(closing: true)
        if updating { setHandoff("host-exited", host: "closed") }
    }

    private func setHandoff(_ state: String, host: String? = nil) {
        handoff["state"] = state
        if let host = host { handoff["host"] = host }
        handoff["at"] = ISO8601DateFormatter().string(from: Date())
    }

    func prepare(limit: Int, snapshot: CoreSnapshot) throws -> CoreRecord {
        guard !updating else { throw ProtoError.failure(msg("update.in_progress")) }
        updating = true
        setHandoff("prepared")
        let response = snapshot(core.current)
        do { try checkResponseCapacity(response, limit: limit) }
        catch { updating = false; handoff = [:]; throw error }
        log("update-prepare", "")
        return response
    }

    func quitForUpdate() throws {
        guard updating else { throw ProtoError.failure(msg("update.not_in_progress")) }
        if ["quitting-host", "confirming", "saving"].contains(handoff["state"] as? String ?? "") { return }
        guard alive(pid) else { setHandoff("host-exited", host: "none"); return }
        guard authority.signal(SIGUSR2, pid: pid, instance: instance) else {
            log("host-await-reconnect", "pid=\(pid)")
            throw ProtoError.failure(msg("ui.host_identity_or_window_is_not_ready"))
        }
        setHandoff("quitting-host")
        log("update-host-quit", "pid=\(pid)")
    }

    // Only the next running Host poll or process exit may clear stopping.
    func cancelUpdate(centerClosed: Bool = false) {
        updating = false
        handoff = [:]
        log(centerClosed ? "update-reset-center-closed" : "update-cancel", "")
    }

    private enum HandoffState: String { case confirming, cancelled, saving, saveFailed = "save-failed" }

    func reportHandoff(_ payload: CoreRecord) throws {
        try requireOwner(payload)
        guard updating, let raw = payload["state"] as? String, let state = HandoffState(rawValue: raw)
        else { throw ProtoError.failure(msg("update.not_in_progress")) }
        stopping = state != .cancelled
        setHandoff(raw, host: raw)
        log("update-host-state", raw)
    }
}
