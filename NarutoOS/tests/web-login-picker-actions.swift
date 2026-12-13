import AppKit
import WebKit

extension CredentialPickerCheck {
    func strings(_ language: String) throws -> [String: String] {
        let data = try Data(contentsOf: URL(fileURLWithPath: "src/shared/messages.json"))
        let messages = try JSONDecoder().decode([String: [String: String]].self, from: data)
        let keys = ["password.trigger", "password.siteAccounts", "password.currentSite", "password.savedAccounts",
                    "password.reading", "password.noMatchShort", "password.noneSite", "error.passwordRead", "error.passwordSelection"]
        return messages.filter { keys.contains($0.key) }.compactMapValues { $0[language] }
    }

    func key(_ code: UInt16, _ text: String, hold: Bool = false, repeating: Bool = false) async throws {
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            if hold && type == .keyUp { break }
            guard let event = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                characters: text, charactersIgnoringModifiers: text, isARepeat: repeating && type == .keyDown, keyCode: code) else {
                throw Failure("create WebKit key")
            }
            if type == .keyDown { webView.keyDown(with: event) } else { webView.keyUp(with: event) }
        }
        try await Task.sleep(for: .milliseconds(35))
    }

    func typeText(_ text: String, password: Bool = false) async throws {
        window.makeFirstResponder(webView)
        _ = try await webView.evaluateJavaScript("document.querySelector('#\(password ? "pass" : "user")').select()")
        if text.isEmpty { try await key(51, "\u{7f}") }
        else { webView.insertText(text) }
    }

    func inputQuery(_ value: String) async throws -> Message {
        let before = events.count
        try await typeText(value)
        return try await wait("trusted editing sends the current filter") {
            events.dropFirst(before).first { $0["type"] as? String == "credential-query" && $0["query"] as? String == value }
        }
    }

    func hit(_ selector: String, fraction: Double = 0.5) async throws {
        let coords = try await webView.callAsyncJavaScript("""
            const el = window.fixturePicker.querySelector(selector) || document.querySelector(selector);
            const r = el.getBoundingClientRect();
            return [(r.left + r.width * fraction) * scale, (r.top + r.height / 2) * scale];
            """, arguments: ["selector":selector, "fraction":fraction, "scale":webView.pageZoom], contentWorld: .defaultClient)
        guard let point = coords as? [Double] else { throw Failure("coordinates for " + selector) }
        try await click(point)
    }

    func checkActions(_ url: URL) async throws {
        let closed = "picker.querySelector('.box').hidden"
        let cancelled = try await reload(url)
        try await hit(".trigger")
        try respond(to: cancelled, with: list)
        try await expect(closed + " && " + unchanged, "second key click must dismiss a late list")

        window.makeFirstResponder(webView)
        _ = try await webView.callAsyncJavaScript("window.fixturePicker.querySelector('.trigger').focus()",contentWorld:.defaultClient)
        let opened = events.count
        try await key(36, "\r")
        _ = try await wait("keyboard invokes key") {
            self.events.dropFirst(opened).first { $0["type"] as? String == "credential-query" && $0["query"] as? String == "" }
        }
        try await key(53,"\u{1b}")
        _ = try await inputQuery("a"+String(repeating:"e\u{301}",count:160))
        let filtered = try await inputQuery("the")
        try respond(to: filtered, with: ["type":"list", "query":"the", "accounts":list["accounts"]!])
        try await expect(offered + " && picker.querySelector('mark').textContent==='the'", "substring filter")
        let all = try await query(url)
        try await expect("user.value==='the'", "key must retain the filter text")
        try respond(to: all, with: list)
        try await key(125, "\u{f701}")
        try await expect("picker.querySelector('[aria-selected=true]')!==null", "keyboard highlight")
        let before = events.count
        try await key(36, "\r", hold:true)
        _ = try await wait("keyboard selection") {
            events.dropFirst(before).first { $0["type"] as? String == "credential-select" && $0["id"] as? String == self.accountID }
        }
        try respond(to: all, with: fill)
        try await expect(filled,"keyboard selection returned")
        try await key(36,"\r",repeating:true)
        try await expect(filled + " && " + closed + " && !user.form.dataset.submits", "keyboard fill never submits")
        let changed = try await inputQuery("no-match")
        try await expect("pass.value===''", "switching account retained the filled password")
        try respond(to: changed, with: ["type":"list","query":"no-match","accounts":[]])
        try await expect("picker.querySelector('.note').dataset.copy==='password.noMatchShort'", "no match")
        let empty = try await inputQuery("")
        try respond(to: empty, with: ["type":"list","query":"","accounts":[]])
        try await expect("picker.querySelector('.note').dataset.copy==='password.noneSite'", "empty site")
        try await key(53, "\u{1b}")
        try await expect(closed + " && !user.value", "escape")

        let manual = try await reload(url)
        try await select(manual)
        try respond(to: manual, with: fill)
        try await expect(filled, "before manual edit")
        try await typeText("edited", password: true)
        try await typeText("synthetic-password", password: true)
        _ = try await inputQuery("another")
        try await expect("pass.value==='synthetic-password'", "manual edit restored same value")
        let denied = try await reload(url)
        try await select(denied)
        try await typeText("edited", password: true)
        try respond(to: denied, with: fill)
        try await expect("user.value==='synthetic' && pass.value==='edited'", "manual password during authorization")
        let stale = try await reload(url)
        try await select(stale)
        try await typeText("changed")
        try respond(to: stale, with: fill)
        try await expect("user.value==='changed' && !pass.value", "changed username during authorization")
        let escape = try await reload(url)
        try await select(escape)
        try await key(53, "\u{1b}")
        try respond(to: escape, with: fill)
        try await expect(unchanged + " && " + closed, "cancelled selection")
        let replaced = try await reload(url)
        try await select(replaced)
        _ = try await webView.evaluateJavaScript("document.querySelector('#pass').replaceWith(document.querySelector('#pass').cloneNode())")
        try respond(to: replaced, with: fill)
        try await expect(unchanged, "replaced password node")
        let ignored = try await reload(url)
        try respond(to: ignored, with: list)
        let offset = events.count
        _ = try await webView.callAsyncJavaScript("window.fixturePicker.querySelector('.item').click()", contentWorld: .defaultClient)
        try await key(36, "\r")
        try await expect("user.form.dataset.submits==='1' && !pass.value", "Enter without selection belongs to the site")
        guard !events.dropFirst(offset).contains(where: { $0["type"] as? String == "credential-select" }) else {
            throw Failure("untrusted selection")
        }
        print("PASS key, filter, clear, explicit selection, cancel, Enter, manual edits, replacement and delayed authorization")
        try await checkBoundaries(url)
        try await checkLayouts(url)
    }


    func checkBoundaries(_ url: URL) async throws {
        for manual in [false, true] {
            let offer = try await reload(url)
            try await select(offer)
            try respond(to: offer, with: fill)
            try await expect(filled, "before replacing username")
            if manual { try await typeText("manual", password: true) }
            _ = try await webView.evaluateJavaScript("""
                const old = document.querySelector('#user'), fresh = old.cloneNode();
                fresh.value=''; old.replaceWith(fresh);
                """)
            _ = try await inputQuery("other")
            try await expect(manual ? "pass.value==='manual'" : "!pass.value", "password ownership after username replacement")
        }
        let first = try await reload(url)
        try await select(first)
        try respond(to: first, with: fill)
        try await expect(filled, "before second selection")
        for _ in 0..<3 {
            _ = try await webView.evaluateJavaScript("document.querySelector('#user').replaceWith(document.querySelector('#user').cloneNode())")
            try await Task.sleep(for:.milliseconds(60))
            try await expect(filled + " && getComputedStyle(user).paddingRight==='68px'", "clone does not accumulate key padding")
        }
        let second = try await query(url)
        try await select(second)
        try respond(to: second, with: otherFill)
        try await expect("user.value==='synthetic-old' && pass.value==='synthetic-old-password'", "second selection")
        let cancelled = try await reload(url)
        try await hit(".trigger")
        try respond(to: cancelled, with: list)
        try await typeText("partial")
        let start = events.count
        try await typeText("last")
        try await hit(".trigger")
        try await Task.sleep(for: .milliseconds(180))
        let queries = events.dropFirst(start).filter { $0["type"] as? String == "credential-query" }
        guard queries.count == 1, queries.first?["query"] as? String == "" else { throw Failure("key cancels delayed filter") }
        try respond(to: queries[0], with: list)
        try await key(48, "\t")
        try await expect("picker.querySelector('.box').hidden && document.activeElement!==user", "Tab moves without selection")
        let late = try await reload(url)
        _ = try await webView.evaluateJavaScript("document.querySelector('#user').value='different'")
        try respond(to: late, with: list)
        try await expect("!picker.querySelector('.item')", "key replies require original username")
        let handler = try await reload(url)
        try await select(handler)
        _ = try await webView.evaluateJavaScript("""
            document.querySelector('#pass').addEventListener('input',()=>{ document.querySelector('#user').value='other'; },{once:true});
            """)
        try respond(to: handler, with: fill)
        try await expect("user.value==='other' && !pass.value", "password handler switched account")
        _ = try await reload(url)
        try await hit(".trigger")
        _ = try await webView.evaluateJavaScript("document.documentElement.style.setProperty('--width','108px')")
        try await Task.sleep(for:.milliseconds(100))
        try await expect("!picker.querySelector('.trigger').offsetWidth && !user.style.paddingRight", "tight input must remain usable")
        _ = try await webView.evaluateJavaScript("document.documentElement.style.setProperty('--width','220px')")
        try await Task.sleep(for:.milliseconds(100))
        try await expect("picker.querySelector('.trigger').offsetWidth>0 && user.offsetWidth===220", "key returns when space permits")
        print("PASS replacement, re-selection, delayed filter, Tab, stale text and site handlers")
    }

    func snapshot(_ name: String) async throws {
        guard let path = ProcessInfo.processInfo.environment["NARUTO_PICKER_REPORT"] else { return }
        let config = WKSnapshotConfiguration()
        config.snapshotWidth = NSNumber(value: Double(webView.bounds.width))
        let image = try await webView.takeSnapshot(configuration: config)
        guard let tiff = image.tiffRepresentation,
              let data = NSBitmapImageRep(data:tiff)?.representation(using:.png, properties:[:]) else {
            throw Failure("snapshot " + name)
        }
        try data.write(to: URL(fileURLWithPath:path).appendingPathComponent(name + ".png"))
    }

    func showRows() async throws {
        let before = events.count
        try await hit(".trigger")
        let query = try await wait("layout key") {
            self.events.dropFirst(before).first { $0["type"] as? String == "credential-query" }
        }
        guard query["query"] as? String == "" else { throw Failure("layout filter") }
        let accounts = (1...16).map { i in
            ["id":UUID().uuidString, "username":i == 2 ? "long-synthetic-account-name@example.invalid" : "demo-\(i)@example.invalid"]
        }
        try respond(to:query,with:["type":"list","query":"","accounts":accounts])
        try await expect("picker.querySelectorAll('.item').length===16", "long list")
    }

    func checkLayout(_ name: String) async throws {
        let report = try await webView.callAsyncJavaScript("""
            const picker=window.fixturePicker,box=picker.querySelector('.box'),body=picker.querySelector('.body');
            const key=picker.querySelector('.trigger').getBoundingClientRect();
            const user=document.querySelector('#user'),r=user.getBoundingClientRect(),b=box.getBoundingClientRect();
            const system=document.querySelector('#system');
            const clear=[...document.querySelectorAll('a,button,input,label')].filter(el=>el.getClientRects().length).every(el=>{
              const q=el.getBoundingClientRect();
              return q.right<=b.left||q.left>=b.right||q.bottom<=b.top||q.top>=b.bottom;
            });
            const valid=!box.hidden&&clear&&b.left>=0&&b.right<=innerWidth+1&&b.bottom<=innerHeight+1&&b.top>=0&&
              body.scrollHeight>body.clientHeight&&body.clientHeight>32&&key.left>r.left&&key.right<=r.right-31&&
              key.top>=r.top&&key.bottom<=r.bottom&&parseFloat(getComputedStyle(user).paddingRight)>=r.right-key.left&&
              (system.hidden||system.getBoundingClientRect().left>key.right);
            return [String(valid),box.dataset.side,[r.width,key.left,key.top,b.left,b.top,b.width,b.height].join(',')];
            """, contentWorld:.defaultClient)
        guard let row=report as? [String], row.first=="true" else { throw Failure("layout " + name) }
        print("PASS layout \(name) \(row[1]) width,keyXY,listXYWH \(row[2])")
    }

    func checkHits(open: Bool, language: String) async throws {
        for (id,x) in [("check",0.5),("remember",0.5),("forgot",0.05),("forgot",0.5),
                       ("login",0.5),("third",0.5),("server",0.5),("pass",0.5)] {
            if open { try await showRows() }
            let ok = try await webView.callAsyncJavaScript("""
                const el=document.getElementById(id),r=el.getBoundingClientRect();
                const target=document.elementFromPoint(r.left+r.width*fraction,r.top+r.height/2);
                el.dataset.hits='0';
                window.fixtureChecked=document.querySelector('#check').checked;
                return el.contains(target);
                """,arguments:["id":id,"fraction":x],contentWorld:.defaultClient)
            guard ok as? Bool == true else { throw Failure("page hit " + id) }
            print("PASS hit \(language) open=\(open) \(id) \(x)")
            try await hit("#"+id,fraction:x)
            try await expect("document.getElementById('\(id)').dataset.hits==='1' && picker.querySelector('.box').hidden",
                             "first click " + id)
            if id=="remember" || id=="check" {
                try await expect("window.fixtureChecked!==document.querySelector('#check').checked","checkbox toggle")
            }
            print("PASS click \(language) open=\(open) \(id) \(x)")
        }
    }

    func checkLayouts(_ url: URL) async throws {
        _ = try await reload(url)
        try await hit(".trigger")
        for language in ["zh-CN","en","pt-BR"] {
            let copy = try strings(language)
            let payload = try JSONSerialization.data(withJSONObject:["type":"language","strings":copy])
            login.credentialResponse(String(decoding:payload,as:UTF8.self))
            try await expect("picker.querySelector('.trigger').getAttribute('aria-label')==='\(copy["password.trigger"]!)'", "localized key")
            for dark in [false,true] {
                window.appearance=NSAppearance(named:dark ? .darkAqua : .aqua)
                let name = language + (dark ? "-dark" : "-light")
                try await Task.sleep(for:.milliseconds(100))
                try await snapshot(name+"-closed")
                try await showRows()
                try await checkLayout(name)
                try await snapshot(name+"-open")
                try await hit(".trigger")
            }
            try await checkHits(open:false,language:language)
            try await checkHits(open:true,language:language)
        }
        _ = try await webView.evaluateJavaScript("""
            const css=document.documentElement.style;
            css.setProperty('--width','276px');css.setProperty('--top','324px');
            document.querySelector('#system').hidden=false;
            document.querySelector('#user').value='synthetic.account.long.with.a.caret@example.invalid';
            """)
        try await Task.sleep(for:.milliseconds(100))
        try await showRows()
        try await checkLayout("bottom")
        try await expect("picker.querySelector('.box').dataset.side==='above'", "bottom opens upward")
        try await snapshot("bottom")
        try await hit("#system")
        try await expect("document.querySelector('#system').dataset.hits==='1'", "site-owned suffix click")
        window.setContentSize(NSSize(width:1040,height:390))
        _ = try await webView.evaluateJavaScript("""
            document.documentElement.style.setProperty('--top','90px');
            document.body.style.height='850px';
            """)
        try await Task.sleep(for:.milliseconds(300))
        try await showRows()
        try await checkLayout("side")
        try await expect("['right','left'].includes(picker.querySelector('.box').dataset.side)", "side placement")
        try await snapshot("side")
        _ = try await webView.evaluateJavaScript("window.scrollTo(0,40)")
        try await Task.sleep(for:.milliseconds(120))
        try await checkLayout("scroll")
        webView.pageZoom=1.15
        try await Task.sleep(for:.milliseconds(150))
        try await checkLayout("zoom")
        try await snapshot("zoom")
        try await hit(".trigger")
        try await expect("picker.querySelector('.box').hidden", "key at page zoom")
        print("PASS long list, themes, language, adjacent controls, scrolling and zoom")
    }
}
