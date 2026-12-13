import Foundation

// A cold Keychain lookup may outlive an IPC request. It has no authority to
// change the catalog until a subsequent create passes the revision check.
final class SlotDiscovery {
    private let root: String
    private let project: String
    private var lookup: LoginSlotLookup?
    private var retry = false

    init(root: String, project: String) {
        self.root = root
        self.project = project
    }

    func reset() { lookup = nil; retry = false }
    func observedHost() { lookup = nil }
    func takeRetry() -> Bool {
        defer { retry = false }
        return retry
    }

    func available(_ host: HostLifecycle) throws -> [String] {
        guard !host.stopping, !host.retiring else { throw ProtoError.failure(msg("error.hostStopping")) }
        guard !host.updating else { throw ProtoError.failure(msg("update.in_progress")) }
        // An older Host cannot certify an empty result. After registration,
        // use the same independent lookup as for a cold start.
        if host.pid != 0 && !host.cacheOnly && (host.instance.isEmpty || host.runtime["slotDiscovery"] != nil) {
            if host.runtime["slotDiscovery"] as? String == "failed" {
                retry = true
                throw ProtoError.failure(msg("error.slotsUnavailable"))
            }
            guard host.runtime["slotDiscovery"] as? String == "ready",
                  let slots = host.runtime["slots"] as? [String] else { throw ProtoError.failure(msg("error.slotsPending")) }
            return try slots + LoginSlots.disk(root)
        }
        if lookup?.expired != false { lookup = LoginSlotLookup(project: project, root: root) }
        guard let current = lookup, !current.pending else { throw ProtoError.failure(msg("error.slotsPending")) }
        lookup = nil
        return try current.result() + LoginSlots.disk(root)
    }
}

struct ProfileCatalog {
    private(set) var profiles: [CoreRecord]
    private var selected: [String: String]
    private var deleted: [String]
    private var mutations: [String: CoreRecord]
    private var requestedDeletes = Set<String>()

    init(_ state: CoreRecord) {
        profiles = state["profiles"] as! [CoreRecord]
        selected = state["selectedByRegion"] as? [String: String] ?? [:]
        deleted = state["deletedIds"] as? [String] ?? []
        mutations = state["mutations"] as? [String: CoreRecord] ?? [:]
    }

    func encode(into state: inout CoreRecord) {
        state["profiles"] = profiles
        state["selectedByRegion"] = selected
        state["deletedIds"] = deleted
        state["mutations"] = mutations
    }

    func profile(_ id: String) -> CoreRecord? { profiles.first { $0["id"] as? String == id } }
    var needsHost: Bool { !requestedDeletes.isEmpty }
    var deletions: [CoreRecord] { profiles.filter { $0["deleting"] as? Bool == true } }

    private func fallback(_ region: String) -> String? {
        profiles.first { $0["region"] as? String == region && $0["deleting"] as? Bool != true }?["id"] as? String
    }

    var choices: [String: String] {
        var result = selected
        for region in ["br", "cn"] {
            if let id = selected[region], let current = profile(id),
               current["region"] as? String == region, current["deleting"] as? Bool != true { continue }
            result[region] = fallback(region)
        }
        return result
    }

    func views(_ activity: BatchCoordinator.Activity, host: HostLifecycle) -> [CoreRecord] {
        profiles.map { profile in
            var view = profile
            let id = profile["id"] as! String
            let deleting = profile["deleting"] as? Bool == true
            let busy = activity.occupied.contains(id)
            let clearing = host.cacheIsClearing(id)
            view["runtimeStatus"] = activity.latest[id] ?? "idle"
            view["identityNeedsConfirmation"] = (profile["name"] as? String ?? "") == "历史登录槽位\(profile["slot"] as? Int ?? 0)"
            view["cleanupStatus"] = deleting ? "pending" : NSNull()
            view["cleanupStage"] = profile["deleteError"] as? String ?? ""
            view["cacheBusy"] = busy || host.stopping || host.reconciling || deleting || clearing
            view["deleteBlockedReason"] = clearing ? msg("ui.game_cache_cleaning_in_progress") :
                busy ? msg("ui.close_this_account_s_game_login_or") : ""
            return view
        }
    }

    mutating func remember(_ accepted: [CoreRecord]) {
        var remembered = Set<String>()
        for profile in accepted {
            guard let region = profile["region"] as? String, remembered.insert(region).inserted else { continue }
            selected[region] = profile["id"] as? String
        }
    }

    func receipt(_ id: String, for command: CoreCommand) throws -> CoreRecord? {
        // Preserve exact v1 keys while rejecting aliases before writing a second receipt.
        guard let previous = mutations[id] else {
            guard !mutations.keys.contains(where: { $0.lowercased() == id.lowercased() })
            else { throw ProtoError.failure(msg("ui.request_id_conflict")) }
            return nil
        }
        guard previous["command"] as? String == command.rawValue else {
            throw ProtoError.failure(msg(command == .importLocal ? "ui.import_request_id_conflict" : "ui.request_id_conflict"))
        }
        return previous
    }

    mutating func importLocal(_ payload: CoreRecord, request: String, revision: Int, vault: CoreVault) throws
        -> (receipt: CoreRecord, credentials: [CoreRecord]?) {
        guard managementInteger(payload["revision"]) == revision, managementInteger(revision + 1) != nil,
              let incoming = payload["profiles"] as? [CoreRecord], incoming.count <= 1000,
              let passwords = payload["credentials"] as? [CoreRecord], passwords.count <= 1000
        else { throw ProtoError.failure(msg("ui.invalid_import_format_or_revision")) }
        var seen = Set<String>()
        for profile in incoming {
            guard let id = profile["id"] as? String, let region = profile["region"] as? String, ["br", "cn"].contains(region),
                  let slot = managementInteger(profile["slot"]), slot > 0, id == "\(region)-\(slot)",
                  seen.insert(id).inserted, !deleted.contains(id)
            else { throw ProtoError.failure(msg("ui.imported_slot_is_duplicate_deleted_or_invalid")) }
            let (name, note) = try checkedName(profile)
            if let i = profiles.firstIndex(where: { $0["id"] as? String == id }) {
                guard profiles[i]["deleting"] as? Bool != true else { throw ProtoError.failure(msg("ui.imported_profile_is_being_cleaned_up")) }
                profiles[i]["name"] = name
                profiles[i]["serverNote"] = note
            } else {
                profiles.append(["id": id, "region": region, "slot": slot, "generation": 1, "name": name, "serverNote": note])
            }
        }
        if let values = payload["selectedByRegion"] as? CoreRecord {
            for region in ["br", "cn"] {
                if let id = values[region] as? String, profile(id)?["region"] as? String == region { selected[region] = id }
            }
        }
        if let ids = payload["deletedIds"] {
            guard let values = ids as? [String], values.allSatisfy(validSlotID)
            else { throw ProtoError.failure(msg("ui.imported_slot_is_duplicate_deleted_or_invalid")) }
            for id in values where profile(id) == nil && !deleted.contains(id) { deleted.append(id) }
        }
        let imported = try vault.mergedImport(passwords)
        let receipt: CoreRecord = ["command": CoreCommand.importLocal.rawValue, "profiles": incoming.count,
                                   "credentialsChanged": imported.changed, "credentialsTotal": imported.records.count]
        mutations[request] = receipt
        return (receipt, imported.changed > 0 ? imported.records : nil)
    }

    mutating func restore(_ names: [String], root: String) throws -> Bool {
        let additions = try LoginSlots.historical(names, profiles: profiles, deleted: deleted)
        guard !additions.isEmpty else { return false }
        _ = try LoginSlots.disk(root)
        profiles.append(contentsOf: additions)
        return true
    }

    private mutating func create(_ payload: CoreRecord, slots: () throws -> [String]) throws -> String {
        guard let region = payload["region"] as? String, ["br", "cn"].contains(region)
        else { throw ProtoError.failure(msg("ui.invalid_region")) }
        let (name, note) = try checkedName(payload)
        let additions = try LoginSlots.historical(slots(), profiles: profiles, deleted: deleted)
        let used = ((profiles + additions).compactMap { $0["id"] as? String } + deleted)
            .filter { $0.hasPrefix(region + "-") }.compactMap { Int($0.dropFirst(3)) }
        let maximum = used.max() ?? 0
        guard maximum < LoginSlots.maximum else { throw ProtoError.failure(msg("error.slotsUnavailable")) }
        let slot = maximum + 1, id = "\(region)-\(slot)"
        profiles.append(contentsOf: additions)
        profiles.append(["id": id, "region": region, "slot": slot, "generation": 1, "name": name, "serverNote": note])
        selected[region] = id
        return id
    }

    mutating func apply(_ command: CoreCommand, payload: CoreRecord, request: String,
                        slots: () throws -> [String], canDelete: (String) throws -> Void) throws -> CoreRecord {
        let id: String
        if command == .create {
            id = try create(payload, slots: slots)
        } else {
            guard let target = payload["id"] as? String, let i = profiles.firstIndex(where: { $0["id"] as? String == target })
            else { throw ProtoError.failure(msg("ui.profile_no_longer_exists")) }
            id = target
            switch command {
            case .update:
                guard profiles[i]["deleting"] as? Bool != true else { throw ProtoError.failure(msg("ui.cleanup_is_not_finished")) }
                let (name, note) = try checkedName(payload)
                profiles[i]["name"] = name
                profiles[i]["serverNote"] = note
            case .select:
                selected[profiles[i]["region"] as! String] = id
            case .delete:
                try canDelete(id)
                profiles[i]["deleting"] = true
                profiles[i]["deleteRequest"] = request
                profiles[i]["deleteError"] = ""
                requestedDeletes.insert(id)
            default: throw ProtoError.failure(msg("ui.command_or_role_is_not_available"))
            }
        }
        let receipt: CoreRecord = ["command": command.rawValue, "id": id]
        mutations[request] = receipt
        return receipt
    }

    // A failed Host deletion must still leave a readable retry state.
    static func reserveRetry(_ id: String, request: String, in snapshot: inout CoreRecord) {
        guard var views = snapshot["profiles"] as? [CoreRecord],
              let i = views.firstIndex(where: { $0["id"] as? String == id }) else { return }
        let detail = msg("ui.cleanup_incomplete_you_can_retry")
        views[i]["handledDelete"] = request
        views[i]["deleteError"] = detail
        views[i]["cleanupStage"] = detail
        snapshot["profiles"] = views
    }

    mutating func finish(_ results: [DeletionResult]) -> Int {
        var changes = 0
        for result in results {
            guard let i = profiles.firstIndex(where: { $0["id"] as? String == result.id && $0["deleting"] as? Bool == true }),
                  result.request == profiles[i]["deleteRequest"] as? String else { continue }
            requestedDeletes.remove(result.id)
            if result.ok {
                let region = profiles[i]["region"] as! String
                profiles.remove(at: i)
                deleted.append(result.id)
                if selected[region] == result.id { selected[region] = fallback(region) }
            } else {
                if profiles[i]["handledDelete"] as? String == result.request { continue }
                profiles[i]["deleteError"] = msg("ui.cleanup_incomplete_you_can_retry")
                profiles[i]["handledDelete"] = result.request
            }
            changes += 1
        }
        return changes
    }
}
