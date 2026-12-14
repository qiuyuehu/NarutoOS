import AppKit
import WebKit
import CryptoKit

extension Center {
 func recordFixtureView(_ state:[String:Any]) {
  var rows=[String:String]()
  for profile in state["profiles"] as? [[String:Any]] ?? [] {let id=profile["id"] as! String;let status=profile["runtimeStatus"] as? String ?? localized(msg("ui.not_started"));rows[id]="\(profile["name"] as! String) · \(id) · \(status)"}
  try? atomic(["pid":getpid(),"hostPID":state["hostPID"] ?? 0,"rows":rows,"width":window.frame.width,"height":window.frame.height,"engine":"WKWebView","language":interfaceLanguage,"menuTitles":NSApp.mainMenu?.items.flatMap{$0.submenu?.items.map{$0.title} ?? []} ?? [],"settingsOpen":managementOpen,"dragAreaInstalled":window.contentView?.subviews.contains(where:{$0 is CenterDragArea}) == true,"trafficLightCenters":CenterWindowLayout.trafficLightCenters(in:window),"integratedTitlebar":window.styleMask.contains(.fullSizeContentView) && window.titleVisibility == .hidden],root+"/center-view.json")
 }

 // Validate before NSApplication initialization. A packaged app always uses its normal startup.
 static func validateMatrixFixture() -> String? {
  guard Bundle.main.bundleIdentifier != "cn.youye.naruto-os" else {return nil}
  let env=ProcessInfo.processInfo.environment
  let args=CommandLine.arguments.dropFirst()
  guard env["NARUTO_C_MATRIX_MODE"] != nil || args.contains(where:{$0.hasPrefix("--matrix-")}) else {return nil}
  guard let mode=["hidden","behind","reuse","behind-reuse"].first(where:{args.elementsEqual(["--matrix-"+$0])}),
        env["NARUTO_C_MATRIX_MODE"]=="matrix-"+mode+"-v1",
        UUID(uuidString:env["NARUTO_C_MATRIX_SESSION"] ?? "") != nil,
        env["NARUTO_C_FIXTURE"]=="1",env["NARUTO_C_UI_CHECKS"]=="launcher",
        env["NARUTO_C_LAUNCHER_SCREENSHOT_ONLY"]=="1",env["NARUTO_C_AUTO_PROFILES"]==nil,
        env["NARUTO_C_PACKAGED"]==nil,env["NARUTO_C_DEV_REAL"]==nil,
        env["NARUTO_C_ELECTRON"]=="/usr/bin/true",env["NARUTO_C_TOKEN"]?.isEmpty==false,
        let root=env["NARUTO_C_ROOT"],let project=env["NARUTO_C_PROJECT"],
        root.hasPrefix(project+"/.test-artifacts/native-core-launcher-"),
        URL(fileURLWithPath:root).resolvingSymlinksInPath().path==root,
        URL(fileURLWithPath:root).deletingLastPathComponent().path==project+"/.test-artifacts",
        Bundle.main.executableURL?.resolvingSymlinksInPath().path==root+"/center"
  else {exit(1)}
  return mode
 }
 func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!){
  delivery.navigation(ready: true)
  let checkMode=ProcessInfo.processInfo.environment["NARUTO_C_UI_CHECKS"] ?? ""
  let checksByMode=["1":"center-check.js","launcher":"launcher-check.js","login-tabs":"login-tabs-check.js",
                    "i18n":"i18n-check.js","cache":"game-cache-check.js","guard":"edit-guard.js"]
  guard ProcessInfo.processInfo.environment["NARUTO_C_FIXTURE"]=="1",let checkFile=checksByMode[checkMode],
        ProcessInfo.processInfo.environment["NARUTO_C_AUTO_PROFILES"]==nil else{return}
  if var script=try? String(contentsOfFile:project+"/tests/fixtures/native-core/"+checkFile,encoding:.utf8){
   if checkMode=="launcher",ProcessInfo.processInfo.environment["NARUTO_C_LAUNCHER_SCREENSHOT_ONLY"]=="1" {
    if let session=ProcessInfo.processInfo.environment["NARUTO_C_MATRIX_SESSION"] {
     guard !matrixStarted, UUID(uuidString:session) != nil else {exit(1)}
     matrixStarted=true
     runMatrix(script,session:session)
     return
    }
    script="window.__launcherScreenshotOnly=true;\n"+script
   }
   webView.evaluateJavaScript(script,completionHandler:nil)
  }
  if checkMode=="cache" { clickCacheToolbarForFixture() }
  var checks=0
  var capturedLauncherScreenshots=Set<String>()
  Timer.scheduledTimer(withTimeInterval:0.5,repeats:true){timer in
   checks+=1;if checks>120{timer.invalidate();return}
   webView.evaluateJavaScript("JSON.stringify({result:window.__uiTestOutcome||window.__launcherProgress||null,screenshot:window.__launcherScreenshotRequest||null})"){value,error in
    guard let text=value as? String,text != "null",let data=text.data(using:.utf8),let result=try? JSONSerialization.jsonObject(with:data) else{return}
    guard let payload=result as? [String:Any] else{return}
    if checkMode=="launcher",let name=payload["screenshot"] as? String,
       !name.isEmpty,!capturedLauncherScreenshots.contains(name) {
     let safe=String(name.prefix(48)).filter{$0.isLetter || $0.isNumber || $0=="-" || $0=="_"}
     guard !safe.isEmpty else{return}
     capturedLauncherScreenshots.insert(name)
     self.web.takeSnapshot(with:nil){image,error in
      guard let data=image?.tiffRepresentation,let bitmap=NSBitmapImageRep(data:data),let png=bitmap.representation(using:.png,properties:[:]) else{return}
      try? png.write(to:URL(fileURLWithPath:self.root+"/screenshots/"+safe+".png"))
      guard let encoded=try? JSONEncoder().encode(safe),let literal=String(data:encoded,encoding:.utf8) else{return}
      self.web.evaluateJavaScript("window.__launcherScreenshotCaptured = \(literal)",completionHandler:nil)
     }
    }
    guard let outcome=payload["result"] as? [String:Any] else{return}
    if checkMode=="launcher",outcome["ok"]==nil {
     try? atomic(outcome,self.root+"/launcher-progress.json");return
    }
    try? atomic(outcome,self.root+"/ui-check.json");timer.invalidate()
    self.web.takeSnapshot(with:nil){image,error in
     guard let data=image?.tiffRepresentation,let bitmap=NSBitmapImageRep(data:data),let png=bitmap.representation(using:.png,properties:[:]) else{return}
     try? png.write(to:URL(fileURLWithPath:self.root+"/ui-center.png"))
    }
   }
  }
 }
 private func clickCacheToolbarForFixture(){
  web.evaluateJavaScript("""
   JSON.stringify(Object.fromEntries([...document.querySelectorAll('.tools button, .drag-space')].flatMap(node => {
     const {x,y,width,height}=node.getBoundingClientRect();
     if (!node.id) return [['drag-space', [[x+width/2, document.querySelector('.chrome').getBoundingClientRect().height/2]]]];
     if (!width || !height) return [];
     const points=[[x+width/2,y+height/2]];
     points.push([x+1,y+1],[x+width-1,y+1],[x+1,y+height-1],[x+width-1,y+height-1]);
     return [[node.id,points]];
   })))
   """){[weak self] value,_ in
   guard let self=self else{return}
   func report(_ result:String){
    guard let encoded=try? JSONEncoder().encode(result),let literal=String(data:encoded,encoding:.utf8) else{return}
    self.web.evaluateJavaScript("window.__cacheNativeClick = \(literal)",completionHandler:nil)
   }
   guard let text=value as? String,let encoded=text.data(using:.utf8),
         let points=try? JSONDecoder().decode([String:[[Double]]].self,from:encoded),
         let settings=points["settings"]?.first,points["theme-toggle"] != nil,
         points["drag-space"] != nil,let content=self.window.contentView else {
    report("Missing settings toolbar hit-test coordinates");return
   }
   func location(_ point:[Double])->NSPoint {
    self.web.convert(NSPoint(x:point[0],y:self.web.isFlipped ? point[1] : self.web.bounds.height-point[1]),to:nil)
   }
   func validate(_ id:String,_ samples:[[Double]])->Bool {
    for sample in samples {
     let point=location(sample)
     let hit=content.hitTest(content.superview?.convert(point,from:nil) ?? point)
     if id=="drag-space" {if !(hit is CenterDragArea){report("Title bar no longer drags");return false}}
     else if let target=hit,target===self.web || target.isDescendant(of:self.web) {} else {
      report("Native title bar intercepts \(id)");return false
     }
    }
    return true
   }
   for (id,samples) in points where !validate(id,samples){return}
   func click(_ coordinates:[Double])->Bool {
    for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
     guard let event=NSEvent.mouseEvent(with:type,location:location(coordinates),modifierFlags:[],
       timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:self.window.windowNumber,
       context:nil,eventNumber:0,clickCount:1,pressure:type == .leftMouseDown ? 1 : 0) else{return false}
     self.window.sendEvent(event)
    }
    return true
   }
   guard click(settings) else{report("Could not create settings click");return}
   func clickCacheWhenReady(_ attempt:Int){
    self.web.evaluateJavaScript("""
     (()=>{const panel=document.getElementById('settings-panel'),button=document.getElementById('game-cache');
       if(!panel||panel.hidden||!button)return null;
       const {x,y,width,height}=button.getBoundingClientRect();if(!width||!height)return null;
       const points=[[x+width/2,y+height/2],[x+1,y+1],[x+width-1,y+1],[x+1,y+height-1],[x+width-1,y+height-1]];
       return JSON.stringify(points)})()
     """){value,_ in
      guard let raw=value as? String,let data=raw.data(using:.utf8),let samples=try? JSONDecoder().decode([[Double]].self,from:data),let center=samples.first else{
       if attempt>=80{report("Settings sidebar cache button did not become visible")}
       else{DispatchQueue.main.asyncAfter(deadline:.now()+0.1){clickCacheWhenReady(attempt+1)}}
       return
      }
      guard validate("game-cache",samples) else{return}
      guard click(center) else{report("Could not create sidebar cache click");return}
      report("ok")
     }
   }
   clickCacheWhenReady(0)
  }
 }
}

// A single poller owns the document. Each request gets its own deadline and screenshot namespace.
private struct MatrixStep: Codable {
 let session, ticket, name, theme, language: String
 let small:Bool
 let sequence:Int
}

extension Center {
 fileprivate func runMatrix(_ script:String,session:String) {
  let originalWindow=window!, originalWeb=web!
  let reuse=matrixMode?.hasSuffix("reuse")==true
  let pages=["home","picker","settings-game","settings-appearance","settings-accounts","settings-cache","settings-about"]
  var current:MatrixStep?, sequence=0, busy=false, hashes=[String:String]()
  var deadline=ProcessInfo.processInfo.systemUptime+60
  let hardLimit=ProcessInfo.processInfo.systemUptime+900
  Timer.scheduledTimer(withTimeInterval:0.2,repeats:true){ timer in
   let now=ProcessInfo.processInfo.systemUptime
   guard now<deadline,now<hardLimit,self.web === originalWeb,self.window === originalWindow else {exit(1)}
   guard !busy else {return}
   if current==nil {
    let file=self.root+"/matrix-\(sequence).json"
    guard let data=FileManager.default.contents(atPath:file) else {return}
    guard let step=try? JSONDecoder().decode(MatrixStep.self,from:data),
          step.session==session,step.sequence==sequence,UUID(uuidString:step.ticket) != nil,
          ["light","dark"].contains(step.theme),["zh-CN","en","pt-BR"].contains(step.language),
          step.name==(step.small ? "small-" : "normal-")+step.theme+"-"+step.language,
          let encoded=try? JSONEncoder().encode(step),let literal=String(data:encoded,encoding:.utf8) else {exit(1)}
    if sequence>0 {
     guard reuse else {exit(1)}
     self.matrixSize=step.small ? NSSize(width:700,height:490) : NSSize(width:1000,height:700)
     self.fitWindow()
     self.alignTrafficLights()
    }
    self.window.contentView?.layoutSubtreeIfNeeded()
    current=step;hashes.removeAll();deadline=now+60;busy=true
    self.web.evaluateJavaScript("window.__launcherScreenshotOnly=true;window.__matrixStep=\(literal);\n"+script){_,error in
     if error != nil {exit(1)}
     busy=false
    }
    return
   }
   guard let step=current else {return}
   busy=true
   self.web.evaluateJavaScript("JSON.stringify([window.__matrixStep.ticket,window.__launcherScreenshotRequest,window.__uiTestOutcome])"){value,error in
    guard let text=value as? String,let data=text.data(using:.utf8),
          let fields=try? JSONSerialization.jsonObject(with:data) as? [Any],fields.count==3,
          fields[0] as? String==step.ticket else {exit(1)}
    if var ui=fields[2] as? [String:Any] {
     guard ui["ticket"] as? String==step.ticket else {exit(1)}
     if ui["ok"] as? Bool==true && (hashes.count != pages.count || interfaceLanguage != step.language) {exit(1)}
     let w=self.window!
     ui["native"]=["pid":getpid(),"window":w.windowNumber,"mode":self.matrixMode ?? "reference",
      "session":session,"sequence":sequence,"name":step.name,"ticket":step.ticket,
      "width":w.frame.width,"height":w.frame.height,"language":interfaceLanguage,
      "activationRequests":self.activationRequests,"visible":w.isVisible,"key":w.isKeyWindow,
      "integratedTitlebar":w.styleMask.contains(.fullSizeContentView) && w.titleVisibility == .hidden,
      "trafficLightCenters":CenterWindowLayout.trafficLightCenters(in:w),"hashes":hashes] as [String:Any]
     do {try atomic(ui,self.root+"/"+step.ticket+".json")}catch{exit(1)}
     sequence+=1;current=nil;deadline=ProcessInfo.processInfo.systemUptime+60
     if !reuse {timer.invalidate()}
     busy=false;return
    }
    guard let request=fields[1] as? String else {busy=false;return}
    guard hashes.count<pages.count,request==step.ticket+"-"+pages[hashes.count] else {exit(1)}
    let page=pages[hashes.count]
    self.web.takeSnapshot(with:nil){image,error in
     guard current?.ticket==step.ticket,let data=image?.tiffRepresentation,let bitmap=NSBitmapImageRep(data:data),
           let png=bitmap.representation(using:.png,properties:[:]) else {exit(1)}
     do {try png.write(to:URL(fileURLWithPath:self.root+"/screenshots/"+request+".png"),options:.withoutOverwriting)}catch{exit(1)}
     hashes[page]=SHA256.hash(data:png).map{String(format:"%02x",$0)}.joined()
     self.web.evaluateJavaScript("if(window.__launcherScreenshotRequest==='\(request)'){window.__launcherScreenshotRequest=null;window.__launcherScreenshotCaptured='\(request)'}"){_,error in
      if error != nil {exit(1)}
      busy=false
     }
    }
   }
  }
 }
}
