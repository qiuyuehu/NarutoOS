import Foundation
import Darwin

// Only a missing regular path means first launch. Never seed over a broken
// link, unreadable data, or an unverified installed directory.
private func readExisting(_ path: String) throws -> Data? {
    var info = stat()
    if lstat(path, &info) != 0 {
        if errno == ENOENT { return nil }
        throw ProtoError.failure(msg("ui.could_not_read_startup_data"))
    }
    guard info.st_uid == getuid(), info.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG)
    else { throw ProtoError.failure(msg("ui.could_not_read_startup_data")) }
    return try Data(contentsOf: URL(fileURLWithPath: path))
}

struct CoreContents {
    fileprivate(set) var catalog: ProfileCatalog
    fileprivate(set) var batches: BatchCoordinator
    fileprivate(set) var preferences: CoreRecord
    fileprivate(set) var revision: Int

    var gameHostNeeded: Bool { batches.needsHost || catalog.needsHost }
}

typealias CoreSnapshot = (CoreContents) -> CoreRecord

final class CoreState {
    let tokens: [String: String]
    let vault: CoreVault
    let slots: SlotDiscovery
    let initialHost: HostReservation
    private let root: String
    private let path: String
    private var record: CoreRecord
    private var lastSaved = Data()
    private(set) var current: CoreContents

    init(root: String, project: String, env: [String: String]) throws {
        self.root = root
        path = root + "/management.json"
        let state: CoreRecord
        if let data = try readExisting(path) {
            state = try validatedManagement(data)
        } else {
            guard env["NARUTO_C_FIXTURE"] == "1" ||
                    (env["NARUTO_C_PACKAGED"] != "1" && env["NARUTO_C_DEV_REAL"] != "1")
            else { throw ProtoError.failure(msg("ui.original_startup_data_not_found_reinstall_existing")) }
            state = initialManagement()
        }
        record = state
        let capabilities = root + "/capabilities.json"
        if let data = try readExisting(capabilities) {
            guard let saved = try JSONSerialization.jsonObject(with: data) as? [String: String],
                  saved["center"]?.isEmpty == false, saved["host"]?.isEmpty == false,
                  saved["center"] != saved["host"] else { throw ProtoError.failure(msg("ui.could_not_read_startup_data")) }
            tokens = saved
        } else {
            tokens = ["center": UUID().uuidString + UUID().uuidString, "host": UUID().uuidString + UUID().uuidString]
            try atomic(tokens, capabilities)
        }
        vault = CoreVault(root, tokens["center"]!)
        slots = SlotDiscovery(root: root, project: project)
        initialHost = HostReservation(state)
        var preferences = state["preferences"] as! CoreRecord
        let language = initialInterfaceLanguage(preferences)
        for (key, value) in defaultPreferences() where preferences[key] == nil { preferences[key] = value }
        preferences["language"] = language
        current = try CoreContents(catalog: ProfileCatalog(state), batches: BatchCoordinator(root: root, state: state),
                                   preferences: preferences, revision: managementInteger(state["revision"])!)
    }

    // One publication point. No pending receipt, deletion, revision or account
    // reservation becomes visible before both persistence steps have succeeded.
    private func commit(_ proposed: CoreContents, host: HostReservation) throws {
        guard managementInteger(proposed.revision) != nil
        else { throw ProtoError.failure(msg("error.managementField", ["p0": "revision"])) }
        var next = proposed
        var disk = record
        try next.batches.archive(into: &disk)
        next.catalog.encode(into: &disk)
        disk["preferences"] = next.preferences
        disk["revision"] = next.revision
        host.encode(into: &disk)
        let bytes = try json(disk)
        if bytes != lastSaved {
            try atomic(disk, path)
            lastSaved = bytes
        }
        record = disk
        current = next
    }

    func saveHost(_ host: HostReservation, interrupt: Bool = false) throws {
        var next = current
        if interrupt { next.batches.interrupt() }
        try commit(next, host: host)
    }

    func preference(_ request: CoreRequest, host: HostReservation, snapshot: CoreSnapshot) throws -> CoreRecord {
        let payload = request.payload
        var next = current
        if request.command == .speedRate {
            guard let rate = managementInteger(payload["rate"]) else { throw ProtoError.failure(msg("ui.invalid_switch_value")) }
            try validatePreference("gameSpeedRate", rate)
            next.preferences["gameSpeedRate"] = rate
        } else {
            guard managementInteger(payload["revision"]) == current.revision else { throw ProtoError.failure(msg("error.preferenceConflict")) }
            guard let key = payload["key"] as? String else { throw ProtoError.failure(msg("ui.missing_field")) }
            guard let value = payload["value"] else { throw ProtoError.failure(msg("ui.missing_field_value")) }
            try validatePreference(key, value)
            next.preferences[key] = value
            next.revision += 1
        }
        let output = snapshot(next)
        try checkResponseCapacity(output, limit: request.replyLimit)
        try commit(next, host: host)
        return output
    }

    func catalog(_ request: CoreRequest, host: HostLifecycle, snapshot: CoreSnapshot) throws -> CoreRecord {
        let payload = request.payload, command = request.command
        guard !host.reconciling, let id = payload["requestId"] as? String, UUID(uuidString: id) != nil else {
            throw ProtoError.failure(msg(command == .importLocal ? "ui.invalid_import_request_or_reconciliation_state" :
                                         "ui.invalid_request_id_or_reconciliation_state"))
        }
        if let receipt = try current.catalog.receipt(id, for: command) { return receipt }
        var next = current
        next.revision += 1
        if command == .importLocal {
            let imported = try next.catalog.importLocal(payload, request: id, revision: current.revision, vault: vault)
            try checkResponseCapacity(snapshot(next))
            if let records = imported.credentials { try vault.write(records) }
            do { try commit(next, host: host.reservation) }
            catch {
                if imported.credentials != nil { throw ProtoError.failure(msg("error.importPartiallySaved")) }
                throw error
            }
            return imported.receipt
        }
        guard managementInteger(payload["revision"]) == current.revision else { throw ProtoError.failure(msg("error.profileConflict")) }
        let receipt = try next.catalog.apply(command, payload: payload, request: id, slots: { try self.slots.available(host) }) { target in
            try host.checkDeletion(target)
        }
        var candidate = snapshot(next)
        let deletion = command == .delete ? receipt["id"] as? String : nil
        if let target = deletion { ProfileCatalog.reserveRetry(target, request: id, in: &candidate) }
        try checkResponseCapacity(candidate)
        try commit(next, host: host.reservation)
        if let target = deletion { try host.beginDeletion(target) }
        return receipt
    }

    func start(_ request: BatchRequest, host: HostLifecycle, replyLimit: Int, snapshot: CoreSnapshot) throws -> CoreRecord {
        if let old = try current.batches.find(request.id) {
            guard old["profileIds"] as? [String] == request.profiles else { throw ProtoError.failure(msg("ui.request_id_was_reused")) }
            return old
        }
        try host.checkLaunch()
        var next = current
        let launch = next.batches.start(request, catalog: current.catalog, autoClose: current.preferences["autoClose"] as? Bool ?? true,
                                        clearing: host.cacheIsClearing)
        if let first = launch.accepted.first {
            next.preferences["region"] = first["region"]
            next.catalog.remember(launch.accepted)
            next.revision += 1
        }
        try checkResponseCapacity(snapshot(next))
        try checkResponseCapacity(launch.batch, limit: replyLimit)
        try commit(next, host: host.reservation)
        if !launch.accepted.isEmpty { try host.ensure() }
        return launch.batch
    }

    func apply(_ poll: HostPoll, host: HostLifecycle, snapshot: CoreSnapshot) throws -> [TaskAck] {
        var next = current
        next.revision += next.catalog.finish(poll.deletionResults)
        if host.runtime["slotDiscovery"] != nil { slots.observedHost() }
        if !host.stopping, host.runtime["slotDiscovery"] as? String == "ready",
           let names = host.runtime["slots"] as? [String], !names.isEmpty {
            // A failed scan must not discard a valid deletion or task report.
            var restored = next
            do {
                if try restored.catalog.restore(names, root: root) {
                    restored.revision += 1
                    try checkResponseCapacity(snapshot(restored))
                    next = restored
                }
            } catch { host.discoveryFailed() }
        }
        let acks = next.batches.apply(poll)
        try commit(next, host: host.reservation)
        return acks
    }
}
