import Foundation

typealias CoreRecord = [String: Any]

enum CoreRole: String { case center, host }

enum CoreCommand: String {
    case snapshot, centerEnsure = "center.ensure"
    case centerOpen = "center.open", centerClosed = "center.closed"
    case cacheQuery = "cache.query", cacheClear = "cache.clear"
    case patch = "preferences.patch", speedRate = "host.speedRate"
    case create = "catalog.create", update = "catalog.update", select = "catalog.select"
    case delete = "catalog.delete", importLocal = "catalog.importLocal"
    case get = "batch.get", start = "batch.start"
    case prepare = "update.prepare", quitHost = "update.quitHost", cancel = "update.cancel"
    case handoff = "host.updateHandoff", poll = "host.poll", closed = "host.closed"

    func allows(_ role: CoreRole) -> Bool {
        switch self {
        case .snapshot, .centerEnsure: return true
        case .speedRate, .handoff, .poll, .closed:
            return role == .host
        case .centerOpen, .centerClosed, .cacheQuery, .cacheClear, .patch, .create, .update, .select,
             .delete, .importLocal, .get, .start,
             .prepare, .quitHost, .cancel:
            return role == .center
        }
    }
}

struct CoreRequest {
    let command: CoreCommand
    let payload: CoreRecord
    let replyLimit: Int

    init(_ bytes: Data, tokens: [String: String]) throws {
        guard let message = (try? JSONSerialization.jsonObject(with: bytes)) as? CoreRecord,
              managementInteger(message["v"]) == protocolVersion,
              let name = message["role"] as? String, let role = CoreRole(rawValue: name),
              let token = message["token"] as? String, tokens[name] == token
        else { throw ProtoError.failure(msg("ui.authentication_or_protocol_failed")) }
        guard let raw = message["command"] as? String, let command = CoreCommand(rawValue: raw),
              command.allows(role) else { throw ProtoError.failure(msg("ui.command_or_role_is_not_available")) }
        guard let payload = (message["payload"] ?? CoreRecord()) as? CoreRecord
        else { throw ProtoError.failure(msg("ui.missing_field")) }
        self.command = command
        self.payload = payload
        replyLimit = managementInteger(message["responseLimit"]) == responseFrameLimit ? responseFrameLimit : requestFrameLimit
    }

    func centerPID() throws -> Int32 {
        guard let value = managementInteger(payload["pid"]), let pid = Int32(exactly: value), pid > 1
        else { throw ProtoError.failure(msg("ui.missing_field")) }
        return pid
    }
}

struct BatchRequest {
    let id: String
    let profiles: [String]

    init(_ payload: CoreRecord) throws {
        guard let id = payload["requestId"] as? String, UUID(uuidString: id) != nil,
              let ids = payload["profileIds"] as? [String], !ids.isEmpty, ids.count <= 20
        else { throw ProtoError.failure(msg("ui.invalid_launch_parameters_or_reconciliation_state")) }
        self.id = id
        profiles = ids
    }
}

private func invalidReport() -> ProtoError { .failure(msg("ui.missing_field")) }

struct TaskReport {
    let operation: String
    let profile: String
    let status: HostTaskStatus
    let generation: Int?
    let batch: String?

    init(_ record: CoreRecord) throws {
        guard let operation = record["operationId"] as? String, UUID(uuidString: operation) != nil,
              let profile = record["profileId"] as? String, validSlotID(profile),
              let raw = record["status"] as? String, let status = HostTaskStatus(rawValue: raw)
        else { throw invalidReport() }
        self.operation = operation
        self.profile = profile
        self.status = status
        // A missing v1 field is distinct from an invalid one.
        generation = managementInteger(record["generation"])
        batch = record["batchId"] as? String
        guard record["generation"] == nil || (generation ?? 0) > 0,
              record["batchId"] == nil || UUID(uuidString: batch ?? "") != nil
        else { throw invalidReport() }
    }
}

struct TaskAck {
    let operation: String
    let profile: String
    let generation: Int
    let instance: String
    let status: HostTaskStatus

    var payload: CoreRecord {
        ["operationId": operation, "profileId": profile, "generation": generation,
         "instance": instance, "status": status.rawValue]
    }
}

struct DeletionResult {
    let id: String
    let request: String
    let ok: Bool

    init(_ value: CoreRecord) throws {
        guard let id = value["id"] as? String, validSlotID(id),
              let request = value["requestId"] as? String, UUID(uuidString: request) != nil,
              let ok = managementBoolean(value["ok"]) else { throw invalidReport() }
        self.id = id
        self.request = request
        self.ok = ok
    }
}

struct CacheResult {
    enum Outcome { case success(Int), clearFailed, sessionFailed, sizeFailed, legacyFailure }
    let request: String
    let outcome: Outcome
    let loginSessionCleared: Bool

    init(_ value: CoreRecord) throws {
        guard let request = value["requestId"] as? String, !request.isEmpty,
              let ok = managementBoolean(value["ok"]) else { throw invalidReport() }
        self.request = request
        guard let cleared = managementBoolean(value["loginSessionCleared"] ?? false),
              !cleared || ok || value["failureStage"] as? String == "size" else { throw invalidReport() }
        loginSessionCleared = cleared
        if ok {
            guard let bytes = managementInteger(value["bytes"]), bytes >= 0, value["failureStage"] == nil
            else { throw invalidReport() }
            outcome = .success(bytes)
        } else {
            guard value["bytes"] == nil else { throw invalidReport() }
            switch value["failureStage"] {
            case nil: outcome = .legacyFailure // v1 Host could refuse a busy profile without a stage.
            case "clear" as String: outcome = .clearFailed
            case "session" as String: outcome = .sessionFailed
            case "size" as String: outcome = .sizeFailed
            default: throw invalidReport()
            }
        }
    }
}

struct HostPoll {
    let pid: Int32
    let instance: String
    let tasks: [TaskReport]
    let windowShown: Bool
    let stopping: Bool
    let cacheOnly: Bool
    let runtime: CoreRecord
    let activeClears: Set<String>
    let cacheResults: [CacheResult]?
    let deletionResults: [DeletionResult]

    init(_ value: CoreRecord) throws {
        guard let number = managementInteger(value["pid"]), let pid = Int32(exactly: number), pid > 1,
              let instance = value["instance"] as? String, !instance.isEmpty,
              let reports = value["tasks"] as? [CoreRecord],
              let windowShown = managementBoolean(value["windowShown"] ?? false),
              let cacheOnly = managementBoolean(value["cacheOnly"] ?? false),
              let stopping = managementBoolean(value["stopping"] ?? false),
              let runtime = (value["runtime"] ?? CoreRecord()) as? CoreRecord,
              let clears = (value["cacheActiveClears"] ?? []) as? [String], clears.allSatisfy(validSlotID),
              let deletions = (value["deletionResults"] ?? []) as? [CoreRecord],
              !cacheOnly || (reports.isEmpty && deletions.isEmpty)
        else { throw ProtoError.failure("host-identity") }
        self.pid = pid
        self.instance = instance
        // Preserve opaque diagnostics. Check fields used for slot allocation,
        // task ownership and the Center view before accepting a heartbeat.
        if let status = runtime["slotDiscovery"] {
            guard let name = status as? String, ["idle", "pending", "ready", "failed"].contains(name),
                  name != "ready" || runtime["slots"] is [String] else { throw invalidReport() }
        }
        if let slots = runtime["slots"], !(slots is [String]) { throw invalidReport() }
        if let raw = runtime["loginOperation"], !(raw is NSNull) {
            guard let login = raw as? CoreRecord,
                  login["profileId"] == nil || (login["profileId"] as? String).map(validSlotID) == true
            else { throw invalidReport() }
        }
        for key in ["localizationActive", "assistsActive", "speedActive"] where runtime[key] != nil {
            guard managementBoolean(runtime[key]) != nil else { throw invalidReport() }
        }
        if let rate=runtime["rate"] {
            guard managementBoolean(rate)==nil,let value=rate as? Int,(1...10).contains(value) else{ throw invalidReport() }
        }
        if let flash = runtime["flash"], !(flash is String) { throw invalidReport() }
        self.windowShown = windowShown
        self.cacheOnly = cacheOnly
        self.stopping = stopping
        self.runtime = runtime
        tasks = try reports.map(TaskReport.init)
        guard Set(tasks.map(\.operation)).count == tasks.count else { throw invalidReport() }
        activeClears = Set(clears)
        deletionResults = try deletions.map(DeletionResult.init)
        if let raw = value["cacheResults"] {
            guard let results = raw as? [CoreRecord] else { throw invalidReport() }
            cacheResults = try results.map(CacheResult.init)
        } else { cacheResults = nil }
    }
}

struct HostPollReply {
    let tasks: [CoreRecord]
    let acks: [TaskAck]
    let profiles: [CoreRecord]
    let preferences: CoreRecord
    let revision: Int
    let deletions: [CoreRecord]
    let discoverSlots: Bool
    let cacheJobs: [CoreRecord]

    var payload: CoreRecord {
        ["tasks": tasks, "taskAcks": acks.map(\.payload), "profiles": profiles,
         "preferences": preferences, "revision": revision, "deletions": deletions,
         "discoverSlots": discoverSlots, "cacheJobs": cacheJobs]
    }
}
