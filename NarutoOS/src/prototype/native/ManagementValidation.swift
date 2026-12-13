import Foundation
import CoreFoundation

func initialManagement() -> [String: Any] {
    ["version": 1, "revision": 1, "preferences": [String: Any](), "batches": [],
     "profiles": [
        ["id": "br-1", "region": "br", "slot": 1, "generation": 1, "name": "巴西服账号"],
        ["id": "cn-1", "region": "cn", "slot": 1, "generation": 1, "name": "国服账号"]
     ]]
}

// JSONSerialization bridges true to an NSNumber that also casts to Int(1).
// Identifiers and revisions must survive the round trip through JavaScript.
func managementInteger(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
          let integer = number as? Int, (-9_007_199_254_740_991...9_007_199_254_740_991).contains(integer)
    else { return nil }
    return integer
}

private typealias Record = [String: Any]

private func invalid(_ path: String) -> ProtoError {
    .failure(msg("error.managementField", ["p0": path]))
}

func managementBoolean(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
}

func validSlotID(_ id: String) -> Bool {
    guard id.hasPrefix("cn-") || id.hasPrefix("br-"),
          let slot = Int(id.dropFirst(3)), slot > 0, slot <= 9_007_199_254_740_991 else { return false }
    return String(slot) == id.dropFirst(3)
}

private func validUUID(_ value: Any?) -> UUID? {
    guard let id = value as? String else { return nil }
    return UUID(uuidString: id)
}

private func validateProfiles(_ state: Record) throws -> [String: Int] {
    guard let profiles = state["profiles"] as? [Record] else { throw invalid("profiles") }
    var generations = [String: Int]()
    for (index, profile) in profiles.enumerated() {
        let path = "profiles[\(index)]"
        guard let region = profile["region"] as? String, ["br", "cn"].contains(region),
              let slot = managementInteger(profile["slot"]), slot > 0,
              let id = profile["id"] as? String, id == "\(region)-\(slot)", generations[id] == nil
        else { throw invalid(path + ".id") }
        guard let generation = managementInteger(profile["generation"]), generation > 0 else { throw invalid(path + ".generation") }
        generations[id] = generation
        guard let name = profile["name"] as? String, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { throw invalid(path + ".name") }
        for key in ["serverNote", "deleteError"] where profile[key] != nil && !(profile[key] is String) {
            throw invalid(path + "." + key)
        }
        if profile["deleting"] != nil && managementBoolean(profile["deleting"]) == nil { throw invalid(path + ".deleting") }
        for key in ["deleteRequest", "handledDelete"] where profile[key] != nil && validUUID(profile[key]) == nil {
            throw invalid(path + "." + key)
        }
        if managementBoolean(profile["deleting"]) == true {
            guard let request = profile["deleteRequest"] as? String else { throw invalid(path + ".deleteRequest") }
            guard let receipt = (state["mutations"] as? [String: Record])?[request],
                  receipt["command"] as? String == "catalog.delete", receipt["id"] as? String == id else {
                throw invalid(path + ".deleteRequest")
            }
        }
    }
    if let raw = state["deletedIds"] {
        guard let deleted = raw as? [String], Set(deleted).count == deleted.count,
              deleted.allSatisfy({ validSlotID($0) && generations[$0] == nil }) else { throw invalid("deletedIds") }
    }
    if let raw = state["selectedByRegion"] {
        guard let selected = raw as? [String: String],
              selected.allSatisfy({ region, id in id.hasPrefix(region + "-") && generations[id] != nil })
        else { throw invalid("selectedByRegion") }
    }
    return generations
}

private func validateMutations(_ raw: Any) throws {
    guard let mutations = raw as? [String: Record] else { throw invalid("mutations") }
    var ids = Set<UUID>()
    for (id, receipt) in mutations {
        guard let uuid = UUID(uuidString: id), ids.insert(uuid).inserted,
              let command = receipt["command"] as? String, !command.isEmpty else { throw invalid("mutations") }
        switch command {
        case "catalog.create", "catalog.select", "catalog.update", "catalog.delete":
            guard let profile = receipt["id"] as? String, validSlotID(profile) else { throw invalid("mutations.id") }
        case "catalog.importLocal":
            for key in ["profiles", "credentialsChanged", "credentialsTotal"] {
                guard let count = managementInteger(receipt[key]), count >= 0 else { throw invalid("mutations." + key) }
            }
        default: break // Preserve opaque extension receipts.
        }
    }
}

// A v1 record holds either a Core decision or the last state reported by Host.
enum HostTaskStatus: String {
    case queued, loginRequired = "login-required", loading, ready, failed, cancelled, closed

    var isTerminal: Bool { self == .closed || self == .cancelled }
}

enum BatchStatus: Equatable {
    case pending, interrupted, rejected, host(HostTaskStatus)

    init?(_ value: Any?) {
        guard let name = value as? String else { return nil }
        switch name {
        case "pending": self = .pending
        case "interrupted": self = .interrupted
        case "rejected": self = .rejected
        default:
            guard let status = HostTaskStatus(rawValue: name) else { return nil }
            self = .host(status)
        }
    }

    var accepted: Bool {
        if case .host = self { return true }
        return false
    }

    var occupiesProfile: Bool {
        switch self {
        case .pending: return true
        case .host(let status): return !status.isTerminal
        case .rejected, .interrupted: return false
        }
    }

    var running: Bool { accepted && occupiesProfile && self != .host(.failed) }
}

private func validateBatches(_ state: Record, generations: [String: Int]) throws {
    let deleting = Set((state["profiles"] as? [Record] ?? []).compactMap {
        managementBoolean($0["deleting"]) == true ? $0["id"] as? String : nil
    })
    var batchIDs = Set<UUID>(), operationIDs = Set<UUID>()
    for key in ["batches", "recentBatches"] {
        if key == "recentBatches" && state[key] == nil { continue }
        guard let batches = state[key] as? [Record] else { throw invalid(key) }
        for (index, batch) in batches.enumerated() {
            let path = "\(key)[\(index)]"
            guard let id = validUUID(batch["id"]), batchIDs.insert(id).inserted else { throw invalid(path + ".id") }
            if batch["autoClose"] != nil && managementBoolean(batch["autoClose"]) == nil { throw invalid(path + ".autoClose") }
            guard let items = batch["items"] as? [Record], !items.isEmpty else { throw invalid(path + ".items") }
            var profiles = Set<String>()
            for (i, item) in items.enumerated() {
                let itemPath = path + ".items[\(i)]"
                guard let operation = validUUID(item["operationId"]), operationIDs.insert(operation).inserted
                else { throw invalid(itemPath + ".operationId") }
                guard let status = BatchStatus(item["status"]),
                      key == "batches" || !status.occupiesProfile,
                      let accepted = managementBoolean(item["accepted"]),
                      accepted == status.accepted
                else { throw invalid(itemPath + ".status") }
                // Rejections can name a profile that never existed. Historical
                // terminal receipts may refer to a profile that was later deleted.
                guard let profile = item["profileId"] as? String, profiles.insert(profile).inserted,
                      let generation = managementInteger(item["generation"]), generation >= 0,
                      status == .rejected || (generation > 0 && validSlotID(profile)),
                      !status.occupiesProfile || (generations[profile] == generation && !deleting.contains(profile))
                else { throw invalid(itemPath + ".profileId") }
                if let instance = item["instance"] {
                    guard let name = instance as? String, !name.isEmpty else { throw invalid(itemPath + ".instance") }
                }
                if item["reason"] != nil && !(item["reason"] is String) { throw invalid(itemPath + ".reason") }
            }
            // Older snapshots have items only. New requests may repeat a profile
            // in profileIds, but Core creates just one operation per profile.
            if let raw = batch["profileIds"] {
                guard let ids = raw as? [String], Set(ids) == profiles else { throw invalid(path + ".profileIds") }
            }
        }
    }
}

// Archived receipts use the same v1 terminal records as recentBatches.
// Their profiles may no longer exist, so only validate the batch itself.
func validateHistoricalBatch(_ batch: [String: Any]) throws {
    try validateBatches(["batches": [], "recentBatches": [batch]], generations: [:])
}

// Return the original dictionary so known v1 defaults and language fallback
// stay in Core, and fields from other builds are not stripped on the next save.
func validatedManagement(_ data: Data) throws -> [String: Any] {
    guard let state = (try? JSONSerialization.jsonObject(with: data)) as? Record else {
        throw ProtoError.failure(msg("ui.management_data_is_damaged_the_original_file"))
    }
    guard managementInteger(state["version"]) == 1 else { throw invalid("version") }
    guard let revision = managementInteger(state["revision"]), revision > 0 else { throw invalid("revision") }
    guard let prefs = state["preferences"] as? Record else { throw invalid("preferences") }
    for key in defaultPreferences().keys where key != "language" {
        guard let value = prefs[key] else { continue }
        do {
            try validatePreference(key, value)
        } catch { throw invalid("preferences." + key) }
    }
    if let pid = state["hostPID"] {
        guard let number = managementInteger(pid), number == 0 || (number > 1 && number <= Int32.max)
        else { throw invalid("hostPID") }
    }
    if state["hostInstance"] != nil && !(state["hostInstance"] is String) { throw invalid("hostInstance") }
    if state["cacheOnlyHost"] != nil && managementBoolean(state["cacheOnlyHost"]) == nil { throw invalid("cacheOnlyHost") }
    if (managementInteger(state["hostPID"]) ?? 0) == 0,
       !(state["hostInstance"] as? String ?? "").isEmpty || managementBoolean(state["cacheOnlyHost"]) == true {
        throw invalid("hostPID")
    }
    let generations = try validateProfiles(state)
    if let mutations = state["mutations"] { try validateMutations(mutations) }
    try validateBatches(state, generations: generations)
    return state
}
