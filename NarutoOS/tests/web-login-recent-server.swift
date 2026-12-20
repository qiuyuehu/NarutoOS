import AppKit
import WebKit

@MainActor final class RecentServerCheck {
    struct Failure: Error {
        let check: String
        init(_ check: String) { self.check = check }
    }

    static func run(_ url: URL) {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            let fixture = RecentServerCheck()
            var diagnostic: String {
                let size = fixture.window.contentView!.bounds.size
                return "FAIL WebKit recent server (\(Int(size.width))x\(Int(size.height)-42))"
            }
            do {
                try await fixture.checkRecent(url)
                print("PASS WebKit recent server")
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

    private func open(_ url: URL) throws {
        login.embeddedMode = true
        login.hostView = window.contentView
        login.arguments = ["WebLogin", "--bridge", "--session", "--fixture-url", url.absoluteString]
        login.eventSink = { [weak self] message in
            if let event = (try? JSONSerialization.jsonObject(with: Data(message.utf8))) as? [String: Any] {
                self?.events.append(event)
            }
        }
        login.applicationDidFinishLaunching(Notification(name: NSApplication.didFinishLaunchingNotification))
        login.handleInput(Data(#"{"type":"seed","cookies":[]}"#.utf8), entry: url)
    }

    private func checkRecent(_ url: URL) async throws {
        defer { login.disposeEmbedded() }
        try open(url)
        func ready(_ count: Int) async throws {
            _ = try await wait("home document \(count)") {
                self.events.filter { ($0["code"] as? String)?.hasPrefix("home-") == true }.count >= count &&
                    !self.webView.isLoading ? true : nil
            }
        }
        try await ready(1)
        let manual = try await webView.evaluateJavaScript("""
            (() => {
              const form = document.createElement('form');
              form.innerHTML = '<input name="account"><input type="password" name="secret"><button>Login</button>';
              document.body.append(form);
              let accepted = false;
              form.onsubmit = event => {
                event.preventDefault();
                accepted = form.account.value === 'fixture' && form.secret.value === 'synthetic';
              };
              form.account.focus();
              form.account.value = 'fixture';
              form.secret.focus();
              form.secret.value = 'synthetic';
              form.querySelector('button').click();
              form.remove();
              return accepted;
            })()
            """)
        guard manual as? Bool == true else { throw Failure("manual form submission") }
        for script in [
            "titleNode.textContent='Recomendação:'",
            "titleNode.textContent='unknown'",
            "titleNode.textContent='Meus Servidores:'; link.href='https://invalid.example/pt/serverlist/s17'",
            "link.href='/pt/serverlist/s17?ticket=invalid'",
            "link.href='/pt/serverlist/s17'; link.after(link.cloneNode(true))",
            "link.nextSibling.remove(); link.hidden=true",
            "link.hidden=false; document.body.append(Object.assign(document.createElement('input'),{type:'password'}))",
            "document.querySelector('input').remove(); link.className='captcha'"
        ] {
            _ = try await webView.evaluateJavaScript(script + "; void 0")
            try await Task.sleep(for: .milliseconds(350))
            guard webView.url == url, events.filter({ $0["code"] as? String == "home-200" }).count == 1 else {
                throw Failure("unexpected navigation")
            }
        }
        _ = try await webView.evaluateJavaScript("link.className=''")
        try await ready(2)
        try await Task.sleep(for: .milliseconds(500))
        login.reloadPage()
        try await ready(3)
        try await Task.sleep(for: .milliseconds(500))
        login.reloadPage()
        try await ready(5)
        try await Task.sleep(for: .milliseconds(500))
        let codes = events.compactMap { $0["code"] as? String }
        guard codes.filter({ $0 == "resume-open" }).count == 2,
              ["resume-title", "resume-guard", "resume-link", "resume-layout"].allSatisfy(codes.contains)
        else { throw Failure("recent server decisions") }
    }

    func wait<Value>(_ description: String, _ read: () async -> Value?) async throws -> Value {
        for _ in 0..<80 {
            if let value = await read() { return value }
            try await Task.sleep(for: .milliseconds(50))
        }
        throw Failure(description)
    }
}

extension RecentServerCheck {
    static func runRetry(_ cases: [(String, URL)]) {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            do {
                var pages = [String: RecentServerCheck]()
                defer { pages.values.filter { !$0.login.disposed }.forEach { $0.login.disposeEmbedded() } }
                for (name, url) in cases {
                    let page = RecentServerCheck()
                    pages[name] = page
                    page.login.waitForUser = true
                    try page.open(url)
                    if ["resume", "denied", "redirect", "normal"].contains(name) { continue }
                    if name.hasPrefix("network") {
                        // Hold the HTTP response and inject the exact provisional failure.
                        let navigation = try await page.wait(name) {
                            let denied = page.events.contains { $0["code"] as? String == "home-403" }
                            return (name == "networkFirst" || denied) && page.login.mainStatus == nil ? page.login.currentNavigation : nil
                        }
                        try await Task.sleep(for: .milliseconds(100))
                        page.login.webView(page.webView, didFailProvisionalNavigation: navigation,
                            withError: NSError(domain: NSURLErrorDomain, code: NSURLErrorNetworkConnectionLost))
                        continue
                    }
                    _ = try await page.wait(name) {
                        page.login.mainStatus == 403 && !page.webView.isLoading && page.login.homeRetry.pending ? true : nil
                    }
                    switch name {
                    case "manual": page.login.reloadPage()
                    case "hidden": page.login.setEmbeddedHidden(true); page.login.setEmbeddedHidden(false)
                    case "cancel":
                        page.login.terminateLogin()
                        let next = RecentServerCheck()
                        pages["restart"] = next
                        next.login.waitForUser = true
                        try next.open(url)
                        _ = try await next.wait("restart") { next.login.homeRetry.pending ? true : nil }
                        let stale = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
                        next.login.receivedMainResponse(stale, from: page.webView)
                        guard next.login.mainStatus == 403 else { throw Failure("stale response") }
                    case "navigate": page.webView.load(URLRequest(url: url.appendingPathComponent("s19")))
                    case "handoff": _ = try? await page.webView.evaluateJavaScript("location.href='/game'")
                    case "dispose": page.login.disposeEmbedded()
                    default: throw Failure(name)
                    }
                }
                try await Task.sleep(for: .milliseconds(2400))
                for name in ["resume", "handoff"] {
                    guard pages[name]!.events.filter({ $0["type"] as? String == "handoff" }).count == 1 else {
                        throw Failure(name)
                    }
                }
                let denied = pages["denied"]!
                guard denied.events.filter({ $0["code"] as? String == "home-403" }).count == 2 else {
                    throw Failure("second denial")
                }
                denied.login.reloadPage()
                _ = try await denied.wait("manual retry after second denial") {
                    denied.login.mainStatus == 200 ? true : nil
                }
                print("PASS isolated home retries, concurrent sessions and cancellation")
                exit(0)
            } catch {
                fputs("FAIL WebKit home retry: \(error)\n", stderr)
                exit(1)
            }
        }
        app.run()
    }
}
