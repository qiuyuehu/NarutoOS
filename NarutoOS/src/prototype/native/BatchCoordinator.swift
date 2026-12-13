import Foundation

struct BatchCoordinator {
    private let history: BatchHistory
    private var active: [CoreRecord]
    private var recent: [CoreRecord]
    // The newest all-rejected receipt belongs to management until the next
    // commit. It is queryable, but owns no tasks, profiles or login grants.
    private var deferredReceipt: CoreRecord?
    private var newRejection: CoreRecord?

    private var storedBatches: [CoreRecord] {
        guard let deferredReceipt else { return active }
        return active + [deferredReceipt]
    }

    init(root: String, state: CoreRecord) throws {
        history = try BatchHistory(root: root)
        active = state["batches"] as! [CoreRecord]
        recent = state["recentBatches"] as? [CoreRecord] ?? []
    }

    // Only compact the candidate state. A later management write failure leaves
    // the current active records authoritative even if a receipt now exists.
    mutating func archive(into state: inout CoreRecord) throws {
        (active, recent) = try history.compactBatches(storedBatches, recentBatches: recent)
        // No previous active item can mask an early history file for a new
        // rejection. Persist it in the existing v1 batches array first.
        deferredReceipt = newRejection
        newRejection = nil
        state["batches"] = storedBatches
        state["recentBatches"] = recent
    }

    func find(_ id: String) throws -> CoreRecord? {
        try history.findBatch(id, batches: storedBatches, recentBatches: recent)
    }

    func visible(_ preferred: String?) -> [CoreRecord] {
        var display = recent + storedBatches
        if let newRejection { display.append(newRejection) }
        if let id = preferred, let batch = try? find(id) {
            display.removeAll { $0["id"] as? String == id }
            display.append(batch)
        }
        return history.boundedBatches(display)
    }

    private func contains(_ condition: (CoreRecord) -> Bool) -> Bool {
        active.contains { ($0["items"] as! [CoreRecord]).contains(where: condition) }
    }

    var needsHost: Bool {
        contains { BatchStatus($0["status"]) == .pending && $0["accepted"] as? Bool != true }
    }

    func busy(_ id: String) -> Bool {
        contains { $0["profileId"] as? String == id && BatchStatus($0["status"])?.occupiesProfile == true }
    }

    func canLogin(_ operation: String, current: String?) -> Bool {
        contains {
            $0["operationId"] as? String == operation &&
                (["login-required", "loading"].contains($0["status"] as? String ?? "") || current == $0["profileId"] as? String)
        }
    }

    func canSave(_ operation: String) -> Bool {
        contains {
            $0["operationId"] as? String == operation && $0["accepted"] as? Bool == true &&
                ["login-required", "loading", "ready"].contains($0["status"] as? String ?? "")
        }
    }

    struct Activity {
        var latest = [String: String]()
        var occupied = Set<String>()
        var running = Set<String>()
    }

    // The latest status is for display. Every unfinished operation owns its slot.
    func activity() -> Activity {
        var result = Activity()
        for batch in active {
            for item in batch["items"] as! [CoreRecord] {
                guard let id = item["profileId"] as? String, let raw = item["status"] as? String,
                      let status = BatchStatus(raw) else { continue }
                result.latest[id] = raw
                if status.occupiesProfile { result.occupied.insert(id) }
                if status.running { result.running.insert(id) }
            }
        }
        return result
    }

    mutating func interrupt() {
        for b in active.indices {
            var items = active[b]["items"] as! [CoreRecord]
            for i in items.indices where BatchStatus(items[i]["status"])?.occupiesProfile == true {
                items[i]["status"] = "interrupted"
                items[i]["accepted"] = false
            }
            active[b]["items"] = items
        }
    }

    mutating func apply(_ poll: HostPoll) -> [TaskAck] {
        history.applyReports(poll.tasks, from: poll.instance, visible: poll.windowShown, batches: &active, recent: recent)
    }

    func work(_ catalog: ProfileCatalog) -> [CoreRecord] {
        var tasks = [CoreRecord]()
        for batch in active {
            for item in batch["items"] as! [CoreRecord] where BatchStatus(item["status"]) == .pending {
                guard let id = item["profileId"] as? String, let profile = catalog.profile(id),
                      profile["generation"] as? Int == item["generation"] as? Int else { continue }
                var task = item
                task["batchId"] = batch["id"]
                task["profile"] = profile
                tasks.append(task)
            }
        }
        return tasks
    }

    mutating func start(_ request: BatchRequest, catalog: ProfileCatalog, autoClose: Bool,
                        clearing: (String) -> Bool) -> (batch: CoreRecord, accepted: [CoreRecord]) {
        var items = [CoreRecord](), accepted = [CoreRecord](), seen = Set<String>()
        for id in request.profiles where seen.insert(id).inserted {
            let profile = catalog.profile(id).flatMap { $0["deleting"] as? Bool == true ? nil : $0 }
            let reason = profile == nil ? "unknown-profile" :
                clearing(id) ? msg("ui.game_cache_cleaning_in_progress") : ""
            if reason.isEmpty, let profile = profile { accepted.append(profile) }
            items.append(["operationId": UUID().uuidString, "profileId": id,
                          "generation": profile?["generation"] ?? 0,
                          "status": reason.isEmpty ? "pending" : "rejected", "accepted": false, "reason": reason])
        }
        let batch: CoreRecord = ["id": request.id, "profileIds": request.profiles, "items": items, "autoClose": autoClose]
        if accepted.isEmpty { newRejection = batch }
        else { active.append(batch) }
        return (batch, accepted)
    }
}
