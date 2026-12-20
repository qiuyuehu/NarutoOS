import Foundation

struct GameCacheOperations {
    enum Action: String { case query, clear }

    private struct Job {
        let requestId = UUID().uuidString
        let profileId: String
        let region: String
        let slot: Int
        let action: Action
        let clearLoginSession: Bool
        let queuedAt = Date()
        var owner: String?

        var payload: [String: Any] {
            ["requestId": requestId, "profileId": profileId, "region": region,
             "slot": slot, "action": action.rawValue, "clearLoginSession": clearLoginSession]
        }
    }

    private var pending: [String: Job] = [:]
    private var results: [String: [String: Any]] = [:]
    var hasWork: Bool { !pending.isEmpty }

    func isClearing(_ profileId: String) -> Bool { pending[profileId]?.action == .clear }

    mutating func enqueue(_ profile: [String: Any], _ action: Action, clearLoginSession: Bool = false) {
        guard let id = profile["id"] as? String, let region = profile["region"] as? String,
              ["br", "cn"].contains(region), let slot = profile["slot"] as? Int,
              slot > 0, slot <= 9_007_199_254_740_991, id == "\(region)-\(slot)" else { return }
        if let current = pending[id], action == .query || current.action == .clear { return }
        pending[id] = Job(profileId: id, region: region, slot: slot, action: action, clearLoginSession: clearLoginSession)
        results.removeValue(forKey: id)
    }

    mutating func forget(_ id: String) {
        pending.removeValue(forKey: id)
        results.removeValue(forKey: id)
    }

    func snapshot() -> [[String: Any]] {
        Array(results.values) + pending.values.map { job in
            ["profileId": job.profileId, "clearLoginSession": job.clearLoginSession, "status": job.action == .clear ? "clearing" : "loading"]
        }
    }

    mutating func dispatch(to owner: String, allowNew: Bool) -> [[String: Any]] {
        var jobs = pending.values.filter { $0.owner == owner }
        if allowNew {
            let waiting = pending.values.filter { $0.owner == nil }.sorted {
                if $0.action != $1.action { return $0.action == .clear }
                return $0.queuedAt < $1.queuedAt
            }
            for var job in waiting.prefix(max(0, 4 - jobs.count)) {
                job.owner = owner
                pending[job.profileId] = job
                jobs.append(job)
            }
        }
        return jobs.map(\.payload)
    }

    mutating func finish(_ reports: [CacheResult], from owner: String) {
        for report in reports {
            guard let job = pending.values.first(where: { $0.requestId == report.request && $0.owner == owner })
            else { continue }
            let confirmed = !job.clearLoginSession || report.loginSessionCleared
            switch report.outcome {
            case .success(let bytes): finish(job, bytes: confirmed ? bytes : nil)
            case .sizeFailed: finish(job, bytes: nil, sizeFailed: confirmed)
            case .sessionFailed: finish(job, bytes: nil, sessionFailed: true)
            case .clearFailed, .legacyFailure: finish(job, bytes: nil)
            }
        }
    }

    mutating func hostExited(_ owner: String, failWaiting: Bool) {
        for job in pending.values.filter({ $0.owner == owner || (failWaiting && $0.owner == nil) }) {
            finish(job, bytes: nil)
        }
    }

    mutating func expireWaiting() {
        let cutoff = Date().addingTimeInterval(-30)
        for job in pending.values.filter({ $0.owner == nil && $0.queuedAt < cutoff }) {
            finish(job, bytes: nil)
        }
    }

    private mutating func finish(_ job: Job, bytes: Int?, sizeFailed: Bool = false, sessionFailed: Bool = false) {
        pending.removeValue(forKey: job.profileId)
        if let bytes = bytes, bytes >= 0 {
            results[job.profileId] = ["profileId": job.profileId, "loginSessionCleared": job.clearLoginSession, "status": "ready", "bytes": bytes]
        } else {
            let reason = sizeFailed ? "cache.sessionSizeFailed" : sessionFailed ? "cache.sessionFailed" : "cache.sessionIncomplete"
            results[job.profileId] = ["profileId": job.profileId, "status": "error",
                                      "errorAction": sizeFailed ? Action.query.rawValue : job.action.rawValue,
                                      "loginSessionCleared": job.clearLoginSession && sizeFailed,
                                      "error": msg(job.clearLoginSession ? reason : "ui.game_cache_operation_failed")]
        }
    }
}
