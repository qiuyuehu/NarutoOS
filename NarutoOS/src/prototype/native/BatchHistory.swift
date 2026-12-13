import Foundation
import Darwin

struct BatchHistory {
    typealias Batch = [String: Any]

    private let receiptsPath: String

    init(root: String) throws {
        receiptsPath = root + "/batch-receipts"
        try FileManager.default.createDirectory(atPath: receiptsPath, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
    }

    func boundedBatches(_ candidates: [Batch]) -> [Batch] {
        var result: [Batch] = []
        var ids = Set<String>()
        var bytes = 0
        for batch in candidates.reversed() {
            guard let id = batch["id"] as? String, !ids.contains(id) else { continue }
            let size = (try? json(batch).count) ?? Int.max
            if result.count < 16 && size <= 65_536 - bytes {
                result.insert(batch, at: 0)
                ids.insert(id)
                bytes += size
            }
        }
        return result
    }

    // Return candidates only. Core sends these after committing management.json.
    // Legacy Hosts omit generation and batchId; the operation UUID still binds
    // their report to exactly one management item.
    func applyReports(_ reports: [TaskReport], from instance: String, visible: Bool,
                      batches: inout [Batch], recent: [Batch]) -> [TaskAck] {
        var pending = [String: TaskReport]()
        for report in reports { pending[report.operation] = report }
        var acks = [TaskAck]()
        func matches(_ item: Batch, _ report: TaskReport) -> Bool {
            item["profileId"] as? String == report.profile &&
            (report.generation == nil || managementInteger(item["generation"]) == report.generation) &&
            (item["instance"] == nil || item["instance"] as? String == instance)
        }
        func acknowledge(_ item: Batch, _ report: TaskReport) {
            guard report.status.isTerminal, item["instance"] as? String == instance,
                  item["status"] as? String == report.status.rawValue,
                  let generation = managementInteger(item["generation"]) else { return }
            acks.append(TaskAck(operation: report.operation, profile: report.profile,
                                generation: generation, instance: instance, status: report.status))
        }
        for b in batches.indices where !pending.isEmpty {
            var items = batches[b]["items"] as! [Batch]
            for i in items.indices {
                guard let op = items[i]["operationId"] as? String, let report = pending.removeValue(forKey: op),
                      matches(items[i], report), visible || items[i]["accepted"] as? Bool == true,
                      report.batch == nil || report.batch == batches[b]["id"] as? String,
                      let previous = BatchStatus(items[i]["status"])
                else { continue }
                if previous.occupiesProfile {
                    items[i]["status"] = report.status.rawValue
                    items[i]["accepted"] = true
                    items[i]["instance"] = instance
                }
                acknowledge(items[i], report)
            }
            batches[b]["items"] = items
        }
        // Lost response after compaction, possibly followed by a Core restart.
        // Never acknowledge an unknown operation solely on the Host's word.
        for (op, report) in pending where report.status.isTerminal {
            let receipt: Batch?
            if let id = report.batch {
                receipt = try? findBatch(id, batches: batches, recentBatches: recent)
            } else {
                receipt = recent.first { batch in
                    (batch["items"] as? [Batch])?.contains { $0["operationId"] as? String == op } == true
                }
            }
            guard let item = (receipt?["items"] as? [Batch])?.first(where: { $0["operationId"] as? String == op }),
                  matches(item, report) else { continue }
            acknowledge(item, report)
        }
        return acks
    }

    func compactBatches(_ batches: [Batch], recentBatches: [Batch]) throws -> (batches: [Batch], recentBatches: [Batch]) {
        let finished = batches.filter { batch in
            (batch["items"] as! [[String: Any]]).allSatisfy { BatchStatus($0["status"])?.occupiesProfile == false }
        }
        guard !finished.isEmpty else { return (batches, recentBatches) }
        // Finish every receipt write before Core replaces either list.
        for batch in finished {
            guard let id = batch["id"] as? String, UUID(uuidString: id) != nil else {
                throw ProtoError.failure(msg("ui.invalid_historical_batch_id_original_records_were"))
            }
            try atomic(batch, receiptPath(id))
        }
        let ids = Set(finished.compactMap { $0["id"] as? String })
        return (batches.filter { !ids.contains($0["id"] as? String ?? "") }, boundedBatches(recentBatches + finished))
    }

    func findBatch(_ id: String, batches: [Batch], recentBatches: [Batch]) throws -> Batch? {
        guard UUID(uuidString: id) != nil else { throw ProtoError.failure(msg("ui.invalid_batch_id")) }
        if let batch = (batches + recentBatches).first(where: { $0["id"] as? String == id }) { return batch }
        // Distinct strings for the same UUID can share one file on a
        // case-insensitive volume. Never enqueue the second spelling.
        if (batches + recentBatches).contains(where: { ($0["id"] as? String)?.lowercased() == id.lowercased() }) {
            throw ProtoError.failure(msg("ui.request_id_was_reused"))
        }
        let file = receiptPath(id)
        // A failed lookup must not authorize a second operation for this ID.
        // ENOENT can also mean the entire history directory disappeared.
        var info = stat()
        if lstat(file, &info) != 0 {
            guard errno == ENOENT, stat(receiptsPath, &info) == 0,
                  info.st_mode & mode_t(S_IFMT) == mode_t(S_IFDIR)
            else { throw ProtoError.failure(msg("ui.could_not_read_batch_receipt")) }
            return nil
        }
        guard let batch = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: file))) as? Batch,
              batch["id"] as? String == id else {
            throw ProtoError.failure(msg("ui.could_not_read_batch_receipt"))
        }
        try validateHistoricalBatch(batch)
        return batch
    }

    private func receiptPath(_ id: String) -> String { receiptsPath + "/" + id + ".json" }
}
