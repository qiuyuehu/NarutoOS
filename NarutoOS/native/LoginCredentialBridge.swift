import Foundation

/// One embedded login owns one picker. The document token survives hiding,
/// while a query or invalidation advances the native generation.
struct LoginCredentialBridge {
    private enum Stage {
        case reading(String)
        case offered(Set<String>)
        case selecting
    }
    private struct Request {
        let id: String
        let url: String
        var stage: Stage
    }

    private(set) var documentId: String?
    private var page = 0
    private var request: Request?

    mutating func invalidate(newDocument: Bool = false) {
        request = nil
        page += 1
        if newDocument { documentId = nil }
    }

    mutating func register(_ id: String) {
        guard documentId == nil, id.range(of: #"^[a-f0-9]{32}\z"#, options: .regularExpression) != nil else { return }
        documentId = id
    }

    private func matches(_ value: [String: Any], url: URL) -> Bool {
        guard let request, let documentId, value["documentId"] as? String == documentId,
              request.url == url.absoluteString, value["requestId"] as? String == request.id,
              let number = value["page"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return false }
        return (number as? Int) == page && page > 0 && page <= 9_007_199_254_740_991
    }

    mutating func event(_ body: [String: Any], url: URL, origin: String) -> [String: Any]? {
        guard let documentId, body["documentId"] as? String == documentId,
              let id = body["requestId"] as? String,
              id.range(of: #"^p[1-9][0-9]{0,11}\z"#, options: .regularExpression) != nil else { return nil }
        var event: [String: Any] = ["requestId": id, "documentId": documentId, "origin": origin]
        switch body["type"] as? String {
        case "query":
            guard let query = body["query"] as? String, query.count <= 320 else { return nil }
            page += 1
            request = Request(id: id, url: url.absoluteString, stage: .reading(query))
            event["type"] = "credential-query"
            event["query"] = query
        case "select":
            guard matches(body, url: url), case let .offered(ids) = request?.stage,
                  let record = body["id"] as? String, ids.contains(record),
                  record.range(of: #"^[a-f0-9]{32}\z"#, options: .regularExpression) != nil ||
                      UUID(uuidString: record) != nil else { return nil }
            request?.stage = .selecting
            event["type"] = "credential-select"
            event["id"] = record
        default: return nil
        }
        event["page"] = page
        return event
    }

    /// Check the complete envelope before advancing. A malformed or delayed
    /// response must leave the current offer and its pending reply untouched.
    mutating func accept(_ value: [String: Any], url: URL) -> String? {
        guard matches(value, url: url), let stage = request?.stage else { return nil }
        let keys = Set(value.keys).subtracting(["type", "page", "documentId", "requestId"])
        switch (stage, value["type"] as? String) {
        case (.reading(let query), "list"):
            if keys == ["errorKey"], value["errorKey"] as? String == "error.passwordRead" {
                request = nil
            } else {
                guard keys == ["query", "accounts"], value["query"] as? String == query,
                      let accounts = value["accounts"] as? [[String: String]],
                      accounts.allSatisfy({ $0.count == 2 && $0["id"]?.isEmpty == false &&
                          $0["username"]?.isEmpty == false }) else { return nil }
                request?.stage = .offered(Set(accounts.compactMap { $0["id"] }))
            }
            return "__narutoCredentialResponse"
        case (.selecting, "fill"):
            let failed = keys == ["errorKey"] && value["errorKey"] as? String == "error.passwordSelection"
            let filled = keys == ["username", "password"] && (value["username"] as? String)?.isEmpty == false &&
                (value["password"] as? String)?.isEmpty == false
            guard failed || filled else { return nil }
            request = nil
            return "__narutoCredentialFill"
        default: return nil
        }
    }
}
