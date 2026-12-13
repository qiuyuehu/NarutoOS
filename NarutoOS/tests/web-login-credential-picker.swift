import AppKit
import WebKit

@MainActor final class CredentialPickerCheck {
    struct Failure: Error {
        let check: String
        init(_ check: String) { self.check = check }
    }

    static func run(_ url: URL) {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            let fixture = CredentialPickerCheck()
            var diagnostic: String {
                let size = fixture.window.contentView!.bounds.size
                return "FAIL WebKit password picker (\(Int(size.width))x\(Int(size.height)-42))"
            }
            do {
                try await fixture.check(url)
                print("PASS WebKit password picker isolates late replies across reloads and fills only the current selection")
                exit(0)
            } catch let failure as Failure {
                fputs("\(diagnostic): \(failure.check)\n", stderr)
                exit(1)
            } catch {
                fputs("\(diagnostic): unexpected WebKit or serialization error\n", stderr)
                exit(1)
            }
        }
        app.run()
    }

    typealias Message = [String: Any]
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 700, height: 532),
                                  styleMask: [.titled], backing: .buffered, defer: false)
    let login = WebLoginPrototype()
    var webView: WKWebView { login.webView }
    var events: [Message] = []
    var accountID = String(repeating: "a", count: 32)

    private func open(_ url: URL, foreground: Bool = true) throws {
        login.embeddedMode = true
        login.hostView = window.contentView
        login.arguments = ["WebLogin", "--bridge", "--session", "--fixture-url", url.absoluteString]
        login.interfaceStrings = try strings("zh-CN")
        login.eventSink = { [weak self] message in
            if let event = (try? JSONSerialization.jsonObject(with: Data(message.utf8))) as? [String: Any] {
                self?.events.append(event)
            }
        }
        login.applicationDidFinishLaunching(Notification(name: NSApplication.didFinishLaunchingNotification))
        let controller = webView.configuration.userContentController
        guard controller.userScripts.contains(where: {
            $0.source == LoginCredentialScript.source(strings: login.interfaceStrings)
                && $0.injectionTime == .atDocumentEnd && $0.isForMainFrameOnly
        }) else { throw Failure("script registration") }
        // Capture the closed shadow root in the fixture's isolated world for assertions and hit coordinates.
        controller.addUserScript(WKUserScript(source: """
            const attach = Element.prototype.attachShadow;
            Element.prototype.attachShadow = function(options) {
                const root = attach.call(this, options);
                if (options.mode === 'closed') window.fixturePicker = root;
                return root;
            };
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        if foreground { window.makeKeyAndOrderFront(nil) } else { window.orderFront(nil) }
        login.handleInput(Data(#"{"type":"seed","cookies":[]}"#.utf8), entry: url)
    }

    private func check(_ url: URL) async throws {
        defer { login.disposeEmbedded(); window.orderOut(nil) }
        try open(url)
        try await checkReload(url)
        accountID = UUID().uuidString
        try await checkSameDocument(url)
        try await checkActions(url)
    }

    var list: Message {
        ["type": "list", "query": "", "accounts": [["id": accountID, "username": "synthetic-account"]]]
    }
    let fill: Message = ["type": "fill", "username": "synthetic-account", "password": "synthetic-password"]
    let otherFill: Message = ["type": "fill", "username": "synthetic-old", "password": "synthetic-old-password"]
    let readError: Message = ["type": "list", "errorKey": "error.passwordRead"]
    let selectionError: Message = ["type": "fill", "errorKey": "error.passwordSelection"]
    private let reading = "picker.querySelector('.note')?.dataset.copy === 'password.reading'"
    let offered = "picker.querySelector('.name')?.textContent === 'synthetic-account'"
    let unchanged = "user.value === 'synthetic' && pass.value === ''"
    let filled = "user.value === 'synthetic-account' && pass.value === 'synthetic-password'"

    private func checkOtherWindow(_ url: URL, first: Message) async throws {
        let other = CredentialPickerCheck()
        defer {
            other.login.disposeEmbedded()
            other.window.orderOut(nil)
        }
        // Keep both requests pending. Taking focus legitimately dismisses the first picker.
        other.window.setFrameOrigin(window.frame.origin.applying(CGAffineTransform(translationX: 80, y: 50)))
        try other.open(url, foreground: false)
        let second = try await other.query(url)
        guard first["requestId"] as? String == second["requestId"] as? String,
              first["page"] as? Int == second["page"] as? Int,
              first["documentId"] as? String != second["documentId"] as? String else {
            throw Failure("independent views must exercise a request and generation collision")
        }
        try await expect(reading, "first request lost before cross-window responses")
        try await other.expect(reading, "second request lost before cross-window responses")
        try respond(to: second, with: list)
        try other.respond(to: first, with: readError)
        try await expect(reading, "other instance's list reached original window")
        try await other.expect(reading, "original instance's error reached other window")
        try await other.select(second)

        let destination = url.appendingPathComponent("s1")
        other.webView.load(URLRequest(url: destination))
        let next = try await other.query(destination)
        try await other.select(next)
        try other.respond(to: second, with: otherFill)
        try await other.expect(unchanged, "previous page reached a different URL")
        try other.respond(to: next, with: fill)
        try await other.expect(filled, "new page lost selection after navigation")
    }

    private func checkReload(_ url: URL) async throws {
        let oldList = try await query(url)
        try await checkOtherWindow(url, first: oldList)
        // Hold calls that already passed native validation. Replay only their arguments
        // against the real handlers in the next document, separately from late native replies.
        let queuedList = try await capture("__narutoCredentialResponse") { try respond(to: oldList, with: list) }
        let queuedClear = try await capture("__narutoClearCredentialState") { login.clearCredentialState() }
        let oldRead = try await reload(url, after: oldList)
        try respond(to: oldList, with: list)
        try await expect(reading, "late list replaced loading state")
        try await replay("__narutoCredentialResponse", queuedList)
        try await expect(reading, "queued list crossed documents")
        try await replay("__narutoClearCredentialState", queuedClear)
        try await expect(reading, "queued clear crossed documents")

        let oldChoice = try await reload(url, after: oldRead)
        try respond(to: oldRead, with: readError)
        try await expect(reading, "late read error replaced loading state")
        try await select(oldChoice)
        let queuedFill = try await capture("__narutoCredentialFill") { try respond(to: oldChoice, with: otherFill) }

        let oldFill = try await reload(url, after: oldChoice)
        try await select(oldFill)
        try respond(to: oldChoice, with: selectionError)
        try await expect(offered, "late selection error replaced current list")
        try await replay("__narutoCredentialFill", queuedFill)
        try await expect(unchanged, "queued fill crossed documents")

        let current = try await reload(url, after: oldFill)
        try await select(current)
        try respond(to: oldFill, with: otherFill)
        try await expect(unchanged, "late fill changed form")
        try respond(to: current, with: fill)
        try await expect(filled, "late fill consumed current selection")
        try respond(to: current, with: otherFill)
        try await expect(filled, "duplicate fill changed form")
        let again = try await query(url)
        try await expect(filled, "opening all accounts changed input")
        try respond(to: again, with: readError)
        try await expect("picker.querySelector('.note')?.dataset.copy === 'error.passwordRead'", "current read error")
    }

    private func checkSameDocument(_ url: URL) async throws {
        let first = try await reload(url)
        let current = try await inputQuery("synthetic")
        let list = self.list.merging(["query": "synthetic"]) { _, next in next }
        guard first["documentId"] as? String == current["documentId"] as? String,
              let oldRequest = first["requestId"] as? String, oldRequest != current["requestId"] as? String,
              let page = current["page"] as? Int, let previous = first["page"] as? Int, page > previous else {
            throw Failure("same-document query identity")
        }
        try respond(to: first, with: self.list)
        try respond(to: current, with: fill)
        try respond(to: current, with: ["query": "synthetic", "accounts": []])
        for key in ["documentId", "page", "requestId"] {
            var missing = current
            missing[key] = nil
            try respond(to: missing, with: list)
        }
        let invalid: Message = ["documentId": String(repeating: "b", count: 32), "page": previous, "requestId": oldRequest]
        for (key, value) in invalid {
            var wrong = current
            wrong[key] = value
            try respond(to: wrong, with: list)
        }
        let invalidPages: [Any] = [true, String(page), Double(page) + 0.5, 0]
        for value in invalidPages {
            var wrong = current
            wrong["page"] = value
            try respond(to: wrong, with: list)
        }
        try respond(to: current, with: ["type": "unknown", "accounts": []])
        try respond(to: current, with: ["type": "list", "accounts": "bad"])
        try await expect(reading + " && " + unchanged, "invalid or stale reply affected pending query")

        try respond(to: current, with: list)
        try respond(to: current, with: readError)
        try respond(to: current, with: otherFill)
        try await expect(offered + " && " + unchanged, "duplicate list or fill before selection")
        try await clickAccount(current)
        try respond(to: current, with: readError)
        try respond(to: current, with: ["type": "fill", "username": "synthetic-old"])
        try await expect(offered + " && " + unchanged, "invalid reply affected pending selection")
        try respond(to: current, with: selectionError)
        try await expect("picker.querySelector('.note')?.dataset.copy === 'error.passwordSelection'", "current selection error")
        try respond(to: current, with: otherFill)
        try await expect(unchanged, "fill after selection error")

        let hidden = try await query(url)
        try await select(hidden)
        login.setEmbeddedHidden(true)
        try respond(to: hidden, with: otherFill)
        try await expect(unchanged + " && picker.querySelector('.box').hidden", "hidden picker accepted a fill")
        login.setEmbeddedHidden(false)
        let retry = try await query(url)
        try respond(to: hidden, with: selectionError)
        try await expect(reading, "old selection after showing picker")
        try await select(retry)
        try respond(to: retry, with: fill)
        try await expect(filled, "retry after showing picker")

        let changed = try await reload(url)
        try await select(changed)
        // A site handler runs between the username and password writes.
        _ = try await webView.evaluateJavaScript("""
            document.querySelector('[name=username]').addEventListener('input', () => {
                document.querySelector('[name=password]').type = 'text';
            }, {once:true});
            """)
        try respond(to: changed, with: fill)
        try await expect("user.value === 'synthetic-account' && pass.type === 'text' && pass.value === ''",
                         "password leaked into a field repurposed by a username handler")
    }

    private func capture(_ method: String, send: () throws -> Void) async throws -> Any {
        _ = try await webView.callAsyncJavaScript("""
            if (typeof window[method] !== 'function') throw Error();
            delete window.fixtureHeld;
            window[method] = data => { window.fixtureHeld = data; };
            """, arguments: ["method": method], contentWorld: .defaultClient)
        try send()
        let held = try await webView.callAsyncJavaScript("return window.fixtureHeld", contentWorld: .defaultClient)
        guard let held, held is Message || held is String else { throw Failure("capture queued picker call") }
        return held
    }

    private func replay(_ method: String, _ held: Any) async throws {
        _ = try await webView.callAsyncJavaScript("window[method](data)",
            arguments: ["method": method, "data": held], contentWorld: .defaultClient)
    }

    func reload(_ url: URL, after previous: Message? = nil) async throws -> Message {
        _ = try await webView.callAsyncJavaScript("window.fixtureLeaving = true", contentWorld: .defaultClient)
        login.reloadPage()
        let next = try await query(url)
        guard let previous else { return next }
        guard next["requestId"] as? String == previous["requestId"] as? String,
              next["documentId"] as? String != previous["documentId"] as? String,
              next["page"] as? Int != previous["page"] as? Int else {
            throw Failure("reload must reuse request number on a different page")
        }
        return next
    }

    func query(_ url: URL) async throws -> Message {
        let trigger = try await wait("localized trigger is visible in the new document") {
            guard webView.url == url, !webView.isLoading else { return nil as [Double]? }
            let value: Any? = try? await webView.callAsyncJavaScript("""
                if (window.fixtureLeaving) return null;
                const button = window.fixturePicker?.querySelector('.trigger');
                if (button?.getAttribute('aria-label') !== triggerName || !button.getClientRects().length) return null;
                const rect = button.getBoundingClientRect();
                return [rect.x + rect.width / 2, rect.y + rect.height / 2];
                """, arguments: ["triggerName":login.interfaceStrings["password.trigger"]!], contentWorld: .defaultClient)
            return value as? [Double]
        }
        let isolated = try await webView.evaluateJavaScript("typeof window.__narutoCredentialFill === 'undefined'")
        guard isolated as? Bool == true else { throw Failure("page world must not see credential bridge") }
        let before = events.count
        try await click(trigger)
        let query = try await wait("credential query") {
            events.dropFirst(before).first { $0["type"] as? String == "credential-query" }
        }
        guard let request = query["requestId"] as? String, request.range(of: #"^p[0-9]+$"#, options: .regularExpression) != nil,
              let document = query["documentId"] as? String, document.range(of: #"^[a-f0-9]{32}$"#, options: .regularExpression) != nil,
              let page = query["page"] as? Int, page > 0, query["query"] as? String == "" else {
            throw Failure("credential query payload")
        }
        return query
    }

    func select(_ query: Message) async throws {
        try respond(to: query, with: list)
        try await clickAccount(query)
    }

    private func clickAccount(_ query: Message) async throws {
        let row = try await wait("synthetic account is visible") {
            let value: Any? = try? await webView.callAsyncJavaScript("""
                const row = window.fixturePicker?.querySelector('[role=option]');
                if (row?.querySelector('.name')?.textContent !== 'synthetic-account' || !row.getClientRects().length) return null;
                const rect = row.getBoundingClientRect();
                return [rect.x + rect.width / 2, rect.y + rect.height / 2];
                """, contentWorld: .defaultClient)
            return value as? [Double]
        }
        let before = events.count
        try await click(row)
        let selection = try await wait("credential selection") {
            events.dropFirst(before).first { $0["type"] as? String == "credential-select" }
        }
        guard selection["id"] as? String == accountID,
              selection["requestId"] as? String == query["requestId"] as? String,
              selection["page"] as? Int == query["page"] as? Int,
              selection["documentId"] as? String == query["documentId"] as? String else {
            throw Failure("credential selection payload")
        }
    }

    func respond(to event: Message, with fields: Message) throws {
        var payload = fields
        for key in ["requestId", "page", "documentId"] { payload[key] = event[key] }
        let data = try JSONSerialization.data(withJSONObject: payload)
        login.credentialResponse(String(decoding: data, as: UTF8.self))
    }

    // Queue this observation behind the production reply in the same WK content world.
    func expect(_ expression: String, _ description: String) async throws {
        let value = try await webView.callAsyncJavaScript("""
            const picker = window.fixturePicker;
            const user = document.querySelector('[name=username]');
            const pass = document.querySelector('[name=password]');
            return \(expression);
            """, contentWorld: .defaultClient)
        guard value as? Bool == true else { throw Failure(description) }
    }

    func wait<Value>(_ description: String, _ read: () async -> Value?) async throws -> Value {
        for _ in 0..<80 {
            if let value = await read() { return value }
            try await Task.sleep(for: .milliseconds(50))
        }
        throw Failure(description)
    }

    func click(_ coordinates: [Double]) async throws {
        let y = webView.isFlipped ? coordinates[1] : webView.bounds.height - coordinates[1]
        let point = webView.convert(NSPoint(x: coordinates[0], y: y), to: nil)
        guard let container = webView.superview, let target = webView.hitTest(container.convert(point, from: nil)) else {
            throw Failure("hit test inside WebKit view")
        }
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            guard let event = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                                                 timestamp: ProcessInfo.processInfo.systemUptime,
                                                 windowNumber: window.windowNumber, context: nil,
                                                 eventNumber: 0, clickCount: 1, pressure: 1) else {
                throw Failure("create click event")
            }
            if type == .leftMouseDown { target.mouseDown(with: event) }
            else { target.mouseUp(with: event) }
            try await Task.sleep(for: .milliseconds(18))
        }
    }
}
