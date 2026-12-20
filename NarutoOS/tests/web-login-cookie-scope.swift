import Foundation

@main struct CookieScopeCheck {
    @MainActor static func main() {
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--recent-server" {
            RecentServerCheck.run(URL(string: CommandLine.arguments[2])!)
            return
        }
        if CommandLine.arguments[1...].first == "--home-retry" {
            RecentServerCheck.runRetry(CommandLine.arguments.dropFirst(2).map { value in
                let pair = value.split(separator: "=", maxSplits: 1)
                return (String(pair[0]), URL(string: String(pair[1]))!)
            })
            return
        }
        let navigation = NSObject()
        let lost = NSError(domain: NSURLErrorDomain, code: NSURLErrorNetworkConnectionLost)
        let entry = URL(string: "https://naruto.narutowebgame.com/pt/serverlist")!
        func initial() -> HomeRetry {
            var retry = HomeRetry()
            retry.arm(navigation, entry: entry)
            retry.action(URLRequest(url: entry), main: true)
            retry.start(navigation)
            return retry
        }
        var retry = initial()
        precondition(!retry.consume(NSObject(), lost))
        precondition(retry.consume(navigation, lost))
        retry.arm(navigation, entry: entry)
        precondition(!retry.response(navigation, url: entry, status: 403))
        precondition(!retry.consume(navigation, lost))
        retry = initial()
        precondition(retry.response(navigation, url: entry, status: 403))
        precondition(!retry.consume(navigation, lost))
        precondition(!retry.takeRefresh(navigation, url: entry))
        retry = initial()
        precondition(!retry.consume(navigation, NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)))
        precondition(!retry.consume(navigation, lost))
        retry = initial()
        precondition(!retry.response(NSObject(), url: entry, status: 403))
        precondition(retry.response(navigation, url: entry, status: 403))
        retry.commit(navigation, url: entry)
        precondition(retry.takeRefresh(navigation, url: entry))
        precondition(!retry.takeRefresh(navigation, url: entry))
        for status in [200, 401, 429, 500] {
            retry = initial()
            precondition(!retry.response(navigation, url: entry, status: status))
            precondition(!retry.response(navigation, url: entry, status: 403))
        }
        for other in [entry.appendingPathComponent("s1"), URL(string:"https://invalid.example/pt/serverlist")!] {
            retry = initial()
            precondition(!retry.response(navigation, url: other, status: 403))
        }
        retry = initial()
        retry.start(NSObject())
        precondition(!retry.response(navigation, url: entry, status: 403))
        retry = initial()
        var post = URLRequest(url: entry)
        post.httpMethod = "POST"
        retry.action(post, main: true)
        precondition(!retry.response(navigation, url: entry, status: 403))
        retry = initial()
        precondition(retry.response(navigation, url: entry, status: 403))
        precondition(!retry.response(navigation, url: entry, status: 403))
        retry.commit(navigation, url: entry)
        precondition(!retry.takeRefresh(navigation, url: entry))
        print("PASS initial navigation ownership and shared network/403 retry budget")
        let login = WebLoginPrototype()
        let home = "https://naruto.narutowebgame.com/pt/serverlist"
        for status in [200, 403] {
            precondition(login.documentSignal(URL(string: home), status: status) == "home-" + String(status))
            precondition(login.documentSignal(URL(string: home + "/s123?token=SECRET"), status: status) == "server-" + String(status))
        }
        precondition(login.documentSignal(URL(string: "https://invalid.example/pt/serverlist"), status: 403) == nil)
        precondition(login.documentSignal(URL(string: home), status: 404) == nil)
        var bridge = LoginDiagnostics()
        let id = String(repeating: "a", count: 32)
        let event = ["type":"diagnostic", "documentId":id, "code":"session-403"]
        precondition(bridge.accept(["type":"ready", "documentId":id]) == nil)
        precondition(bridge.accept(event) == "session-403")
        precondition(bridge.accept(event.merging(["code":"home-403"]) { _, new in new }) == nil)
        precondition(bridge.accept(event.merging(["url":"SECRET"]) { _, new in new }) == nil)
        bridge = LoginDiagnostics()
        precondition(bridge.accept(["type":"ready", "documentId":String(repeating: "b", count: 32)]) == nil)
        precondition(bridge.accept(event) == nil)
        let hint = ["generation":bridge.generation, "code":"auth-403"]
        precondition(bridge.pageHint(["generation":bridge.generation, "code":"handoff"]) == nil)
        precondition(bridge.pageHint(hint) == "page-hint-auth-403")
        precondition(bridge.pageHint(hint) == nil)
        bridge = LoginDiagnostics()
        precondition(bridge.pageHint(hint) == nil)
        checkLoginTimeout()
        checkExportScope()
        checkSeedDecode()
    }

    @MainActor private static func checkLoginTimeout() {
        func scheduled(_ login: WebLoginPrototype) -> [TimeInterval] {
            var delays: [TimeInterval] = []
            login.scheduleLoginTimeout { delays.append($0) }
            return delays
        }
        func embedded(_ json: String) -> [TimeInterval] {
            let login = WebLoginPrototype()
            login.configureEmbedded(try! JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any])
            return scheduled(login)
        }
        precondition(embedded(#"{"waitForUser":true}"#).isEmpty)
        precondition(embedded(#"{"waitForUser":false}"#) == [900])
        precondition(embedded("{}") == [900])
        let command = WebLoginPrototype()
        command.arguments = ["WebLogin"]
        precondition(scheduled(command) == [30])
        command.arguments.append("--bridge")
        precondition(scheduled(command) == [900])
        print("PASS interactive login skips the total timeout, restore and standalone commands retain deadlines")
    }

    private static func checkExportScope() {
        let base: [HTTPCookiePropertyKey: Any] = [.name: "synthetic_scope", .value: "ordinary", .domain: "naruto.narutowebgame.com", .path: "/"]
        var partitioned = base
        partitioned[HTTPCookiePropertyKey("StoragePartition")] = "https://partition.test"
        partitioned[.value] = "partitioned"
        let plain = HTTPCookie(properties: base)!
        let scoped = HTTPCookie(properties: partitioned)!
        precondition(scoped.properties?[HTTPCookiePropertyKey("StoragePartition")] as? String == "https://partition.test")
        let result = WebLoginCookies.exportRecords([plain, scoped], isFixture: false)
        precondition(result.records.count == 1 && result.records[0]["value"] as? String == "ordinary")
        precondition(result.partitionedExcluded == 1)
        print("PASS partitioned Cookie stays out of unpartitioned Flash snapshot")

        let target = "s776-narutopt.oasgames.com", other = "s777-narutopt.oasgames.com"
        let targetCookie = HTTPCookie(properties: base.merging([.domain: target]) { _, new in new })!
        let otherCookie = HTTPCookie(properties: base.merging([.domain: other]) { _, new in new })!
        let fixtureCookie = HTTPCookie(properties: base.merging([.domain: "127.0.0.1"]) { _, new in new })!
        let candidates = [plain, scoped, targetCookie, otherCookie, fixtureCookie]

        let handoff = WebLoginCookies.exportRecords(candidates, target: target, isFixture: false)
        precondition(handoff.records.compactMap { $0["domain"] as? String } == [plain.domain, target])
        precondition(handoff.partitionedExcluded == 1)
        let snapshot = WebLoginCookies.exportRecords(candidates, isFixture: false)
        precondition(snapshot.records.compactMap { $0["domain"] as? String } == [plain.domain, target, other])
        let fixture = WebLoginCookies.exportRecords(candidates, target: "127.0.0.1", isFixture: true)
        precondition(fixture.records.compactMap { $0["domain"] as? String } == ["127.0.0.1"])
        precondition(fixture.partitionedExcluded == 0)
        print("PASS handoff, session snapshot and loopback fixture retain their Cookie scopes")
    }

    private static func checkSeedDecode() {
        let expiry = Date().addingTimeInterval(3600).timeIntervalSince1970.rounded()
        let session: [String: Any] = ["name": "synthetic_session", "value": "session", "domain": "naruto.narutowebgame.com",
                                     "path": "/", "secure": false, "httpOnly": false, "hostOnly": true, "session": true, "sameSite": "lax"]
        let persistent = session.merging(["name": "synthetic_persistent", "domain": ".oasgames.com", "path": "/game",
                                           "secure": true, "httpOnly": true, "hostOnly": false, "session": false,
                                           "sameSite": "strict", "expirationDate": expiry]) { _, new in new }
        let cookies = WebLoginCookies.decodeSeed([session, persistent], isFixture: false)!
        let records = WebLoginCookies.exportRecords(cookies, isFixture: false).records
        precondition(records.count == 2)
        precondition(NSDictionary(dictionary: records[0]).isEqual(to: session))
        precondition(NSDictionary(dictionary: records[1]).isEqual(to: persistent))

        let loopback = session.merging(["domain": "127.0.0.1"]) { _, new in new }
        precondition(WebLoginCookies.decodeSeed([loopback], isFixture: true)?.first?.domain == "127.0.0.1")
        precondition(WebLoginCookies.decodeSeed([loopback, session], isFixture: true) == nil)
        for change: [String: Any] in [["domain": "unrelated.test"], ["hostOnly": true], ["sameSite": "invalid"],
                                       ["expirationDate": Double.infinity]] {
            let invalid = persistent.merging(change) { _, new in new }
            precondition(WebLoginCookies.decodeSeed([session, invalid], isFixture: false) == nil)
        }
        precondition(WebLoginCookies.decodeSeed(Array(repeating: session, count: 257), isFixture: false) == nil)
        print("PASS seed preserves Cookie attributes and rejects an invalid batch in full")
    }
}
