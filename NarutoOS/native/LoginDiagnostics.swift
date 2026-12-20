import Foundation
import WebKit

/// One isolated main document. Only fixed observations leave WebKit.
struct LoginDiagnostics {
    private var documentId: String?
    private var seen = Set<String>()

    mutating func accept(_ body: [String: Any]) -> String? {
        guard let id = body["documentId"] as? String else { return nil }
        if body["type"] as? String == "ready" {
            if documentId == nil, body.count == 2, id.range(of: #"^[a-f0-9]{32}\z"#, options: .regularExpression) != nil {
                documentId = id
            }
            return nil
        }
        guard id == documentId, body.count == 3, body["type"] as? String == "diagnostic",
              let code = body["code"] as? String,
              ["form", "login-aft", "server-link", "auth-403", "session-403", "servers-403",
               "passport-unknown-403", "status-unavailable"].contains(code),
              seen.insert(code).inserted else { return nil }
        return code
    }

    let generation = UUID().uuidString
    private var hints = Set<String>()

    // Page scripts can forge their own observations. Never promote them to native status.
    mutating func pageHint(_ body: [String: Any]) -> String? {
        guard body.count == 2, body["generation"] as? String == generation,
              let code = body["code"] as? String,
              ["auth", "session", "servers", "passport-unknown"].contains(where: {
                  code == $0 + "-403" || code == $0 + "-unavailable"
              }), hints.insert(code).inserted else { return nil }
        return "page-hint-" + code
    }

    private static let classifier = #"""
    function classify(name){
      const url=new URL(name,location.href);
      if(url.username||url.password)return;
      let stage;
      if(url.origin==='https://passport.oasgames.com'){
        stage='passport-unknown';
        if(['/', '/index.php'].includes(url.pathname)){
          const methods=url.searchParams.getAll('m');
          if(methods.length===1&&methods[0]==='login')stage='auth';
          if(methods.length===1&&methods[0]==='getLoginUser')stage='session';
        }
      }else if(url.origin==='https://odp3.oasgames.com'&&url.pathname==='/api/game/get-user-servers'){
        stage='servers';
      }
      return stage;
    }
    """#

    var pageScript: String {
        #"""
        (()=>{
          if(window.top!==window||!['https://naruto.narutowebgame.com','https://naruto.oasgames.com'].includes(location.origin)
             ||!/^\/pt\/serverlist(?:\/s\d{1,6})?\/?$/.test(location.pathname))return;
          \#(Self.classifier)
          const generation='\#(generation)', sent=new Set();
          function error(_event,xhr,settings){
            try{
              const stage=classify(settings.url);
              if(!stage)return;
              const status=xhr.status;
              const opaque=settings.dataType==='jsonp'||(settings.crossDomain&&settings.dataTypes?.includes('script'));
              if(status!==403&&status!==0&&status!==undefined&&!opaque)return;
              const code=stage+(status===403?'-403':'-unavailable');
              if(sent.has(code))return;
              sent.add(code);
              window.webkit.messageHandlers.narutoPageHint.postMessage({generation,code});
            }catch{}
          }
          let attached=false;
          function attach(){
            try{
              if(attached||typeof window.jQuery!=='function')return;
              window.jQuery(document).on('ajaxError.narutoDiagnostics',error);
              attached=true;
              document.removeEventListener('load',attach,true);
            }catch{}
          }
          document.addEventListener('load',attach,true);
          document.addEventListener('DOMContentLoaded',attach,{once:true});
          attach();
        })();
        """#
    }

    static let source = #"""
    (()=>{
      if(window.top!==window||!['https://naruto.narutowebgame.com','https://naruto.oasgames.com'].includes(location.origin)
         ||!/^\/pt\/serverlist(?:\/s\d{1,6})?\/?$/.test(location.pathname))return;
      \#(classifier)
      const documentId=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
      const post=message=>window.webkit.messageHandlers.narutoDiagnostics.postMessage({...message,documentId});
      const seen=new Set();
      function signal(code){
        if(seen.has(code))return;
        seen.add(code);
        post({type:'diagnostic',code});
      }
      function visible(node){
        const r=node.getBoundingClientRect();
        if(!(r.width>0&&r.height>0&&r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth))return false;
        for(let p=node;p;p=p.parentElement){
          const s=getComputedStyle(p);
          if(s.display==='none'||s.visibility!=='visible'||Number(s.opacity)===0)return false;
        }
        return true;
      }
      function serverLink(node){
        try{
          const url=new URL(node.href);
          return url.origin===location.origin&&!url.username&&!url.password&&
            /^\/pt\/serverlist\/s\d{1,6}\/?$/.test(url.pathname)&&visible(node);
        }catch{return false;}
      }
      // These are visual hints only. They never authorize a session or select a server.
      let timer=0;
      function inspect(){
        timer=0;
        if(!seen.has('form')&&Array.from(document.querySelectorAll('input[type=password],input[name=oaspd]')).some(visible)
           &&Array.from(document.querySelectorAll('.login_btn')).some(visible))signal('form');
        if(!seen.has('login-aft')&&Array.from(document.querySelectorAll('.login_aft')).some(visible))signal('login-aft');
        if(!seen.has('server-link')&&Array.from(document.querySelectorAll('a[href]')).some(serverLink))signal('server-link');
      }
      function schedule(){
        if(timer||(seen.has('form')&&seen.has('login-aft')&&seen.has('server-link')))return;
        timer=setTimeout(inspect,250);
      }
      // Background WebKit views can suspend animation frames indefinitely.
      function ready(){
        post({type:'ready'});
        if(timer)clearTimeout(timer);
        inspect();
      }
      ready();
      window.addEventListener('pageshow',event=>{if(event.persisted){seen.clear();ready();}});
      for(const type of ['load','resize','scroll'])window.addEventListener(type,schedule,true);
      new MutationObserver(schedule).observe(document.documentElement,{subtree:true,childList:true,attributes:true,
        attributeFilter:['class','style','hidden','type','href']});

      // Resource Timing may hide cross-origin status. Never infer it from a network failure.
      try{
        const observer=new PerformanceObserver(list=>{
          for(const entry of list.getEntries()){
            if(!['fetch','xmlhttprequest','script'].includes(entry.initiatorType))continue;
            try{
              const stage=classify(entry.name);
              if(!stage)continue;
              if(entry.responseStatus===403)signal(stage+'-403');
              else if(!entry.responseStatus)signal('status-unavailable');
            }catch{}
          }
        });
        observer.observe({type:'resource',buffered:true});
      }catch{signal('status-unavailable');}
    })();
    """#
}


// Only the navigation returned by the initial entry load owns a retry.
// A retry itself is never armed, and no redirected request is replayed.
struct HomeRetry {
    private var armed = false
    private var navigation: AnyObject?
    private var entry: URL?
    private var requested = false
    private(set) var pending = false
    private var committed = false

    mutating func arm(_ first: AnyObject, entry: URL?) {
        guard !armed else { return }
        armed = true
        navigation = first
        self.entry = entry
    }

    mutating func cancel() {
        navigation = nil
        pending = false
    }

    // The response delegate has no WKNavigation. Only one main request may
    // have been issued since this fresh view loaded its initial entry.
    mutating func action(_ request: URLRequest, main: Bool) {
        guard main, !requested, request.httpMethod == "GET", entry == nil || request.url == entry else {
            cancel()
            return
        }
        requested = true
    }

    mutating func start(_ current: AnyObject?) {
        if current !== navigation || pending { cancel() }
    }

    mutating func response(_ current: AnyObject?, url: URL?, status: Int) -> Bool {
        guard let current, current === navigation else { return false }
        guard !pending, requested, let entry, url == entry, status == 403 else {
            cancel()
            return false
        }
        pending = true
        return true
    }

    mutating func commit(_ current: AnyObject, url: URL?) {
        guard pending, navigation === current, entry == url else { cancel(); return }
        committed = true
    }

    mutating func takeRefresh(_ current: AnyObject?, url: URL?) -> Bool {
        defer { cancel() }
        return pending && committed && navigation === current && entry == url
    }

    mutating func consume(_ failed: AnyObject?, _ error: NSError) -> Bool {
        guard let failed, failed === navigation else { return false }
        defer { cancel() }
        guard !pending else { return false }
        return error.domain == NSURLErrorDomain &&
            [NSURLErrorNetworkConnectionLost, NSURLErrorTimedOut, NSURLErrorNotConnectedToInternet].contains(error.code)
    }
}

extension WebLoginPrototype {
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === self.webView, !disposed else { return }
        homeRetry.cancel()
        resetDocument()
        let root=ProcessInfo.processInfo.environment["NARUTO_C_ROOT"] ?? ""
        if !root.isEmpty {
            let line="{\"time\":\"\(ISO8601DateFormatter().string(from: Date()))\",\"kind\":\"wkcontent-terminated\",\"url\":\"\(redactLogURL(webView.url?.absoluteString))\"}\n"
            let file=root+"/host/events.log"
            if let data=line.data(using:.utf8) {
                if let handle=FileHandle(forWritingAtPath:file) { handle.seekToEndOfFile(); handle.write(data); try? handle.close() }
                else { try? data.write(to:URL(fileURLWithPath:file)) }
            }
        }
        if embedded && mainStatus != 403 {
            // A terminated login page leaves a blank white overlay; reload it.
            let previous = currentNavigation
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                guard let self, !self.disposed, !self.terminating, !self.handingOff,
                      self.currentNavigation === previous, self.mainStatus != 403 else { return }
                self.webView?.reload()
            }
        }
    }

    func documentSignal(_ url: URL?, status: Int) -> String? {
        guard portalPage(url), [200, 403].contains(status) else { return nil }
        return (wrapperPage(url) ? "server-" : "home-") + String(status)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.isForMainFrame, let response = navigationResponse.response as? HTTPURLResponse {
            receivedMainResponse(response, from: webView)
        }
        decisionHandler(.allow)
    }

    func receivedMainResponse(_ response: HTTPURLResponse, from webView: WKWebView) {
        guard webView === self.webView, !disposed, !terminating, !handingOff, currentNavigation != nil else { return }
        if homeRetry.response(currentNavigation, url: response.url, status: response.statusCode) {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self, weak webView] in
                guard let self, let webView, self.webView === webView, !self.disposed,
                      !self.terminating, !self.handingOff, !webView.isHidden, self.mainStatus == 403,
                      self.homeRetry.takeRefresh(self.currentNavigation, url: webView.url) else { return }
                webView.reload()
            }
        }
        mainStatus = response.statusCode
        if embedded, bridge,
           let code = documentSignal(response.url, status: response.statusCode) {
            emit(["type": "diagnostic", "code": code])
        }
    }

    func inspect() {
        guard !completed && !disposed else { return }
        // Only public document metadata; no forms, credentials or Cookie values.
        let script = "({title:document.title,loginForm:!!document.querySelector('.login_btn'),blocked:document.title.includes('Cloudflare')})"
        webView.evaluateJavaScript(script) { [weak self] value, error in
            guard let self = self, !self.completed else { return }
            guard var metadata = value as? [String: Any] else { return }
            let ready = metadata["loginForm"] as? Bool == true || metadata["blocked"] as? Bool == true
            let httpError = (self.mainStatus ?? 0) >= 400
            guard ready || httpError else { return }
            metadata["status"] = self.mainStatus ?? 0
            metadata["ok"] = self.mainStatus == 200 && metadata["loginForm"] as? Bool == true
            self.finish(metadata)
        }
    }


    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        guard webView === self.webView, !disposed, !terminating, !handingOff else { return }
        homeRetry.start(navigation)
        currentNavigation = navigation
        mainStatus = nil
    }

    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        guard webView === self.webView, navigation === currentNavigation else { return }
        homeRetry.cancel()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard !disposed, !terminating, !handingOff, webView === self.webView,
              let navigation, navigation === currentNavigation else { return }
        currentNavigation = nil
        let failure = error as NSError
        if !webView.isHidden, homeRetry.consume(navigation, failure) {
            reloadEntry()
            return
        }
        if failure.code != NSURLErrorCancelled {
            finish(["ok": false, "code": "navigation-failed", "errorCode": failure.code])
        }
    }
}
