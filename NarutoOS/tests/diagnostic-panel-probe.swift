import AppKit

final class Center {
 let window=NSWindow(contentRect:NSRect(x:0,y:0,width:850,height:680),styleMask:[.titled],backing:.buffered,defer:false)
 let diagnostics=Diagnostics(ProcessInfo.processInfo.environment["NARUTO_C_ROOT"]!)
 let hostPid=0
}

@main struct PanelProbe {
 static func views(_ view:NSView)->[NSView]{[view]+view.subviews.flatMap(views)}
 static func wait(_ seconds:Double=0.7){RunLoop.current.run(until:Date(timeIntervalSinceNow:seconds))}
 static func main()throws {
  _=NSApplication.shared
  let center=Center()
  let root=URL(fileURLWithPath:center.diagnostics.root)
  precondition(root.resolvingSymlinksInPath().path==root.path &&
               root.deletingLastPathComponent().path==FileManager.default.currentDirectoryPath+"/.test-artifacts" &&
               root.lastPathComponent.hasPrefix("native-core-panel-"))
  center.diagnostics.begin()
  center.window.center();center.window.orderBack(nil)
  func title(_ key:String)->String{localized(msg("diag."+key))}
  func page()->[NSView]{
   wait()
   guard let view=center.window.attachedSheet?.contentView else{fatalError("missing sheet")}
   return views(view)
  }
  func click(_ key:String){
   let buttons=page().compactMap{$0 as? NSButton}
   guard let button=buttons.first(where:{$0.title==key}) else{fatalError("missing "+key+" "+buttons.map{$0.title}.joined())}
   button.performClick(nil)
  }
  for locale in ["zh-CN","en","pt-BR"] {
   interfaceLanguage=locale
   center.openDiagnostics()
   let all=page()
   let popup=all.compactMap{$0 as? NSPopUpButton}.first!
   precondition(popup.itemTitles==Issue.allCases.map{title($0.rawValue)})
   let buttons=all.compactMap{$0 as? NSButton}
   for key in ["export","start","clear","close"] {
    precondition(buttons.contains{$0.title==title(key) && $0.visibleRect.width>0 && $0.intrinsicContentSize.width<=$0.bounds.width+4})
   }
   let view=all.first!
   let image=view.bitmapImageRepForCachingDisplay(in:view.bounds)!
   view.cacheDisplay(in:view.bounds,to:image)
   try image.representation(using:.png,properties:[:])!.write(to:root.appendingPathComponent(locale+".png"))
   try Data(all.compactMap{($0 as? NSTextField)?.stringValue}.joined(separator:"\n").utf8).write(to:root.appendingPathComponent(locale+".txt"))
   click(title("close"));wait()
  }
  center.openDiagnostics()
  click(title("start"));click(title("stop"));click(title("clear"))
  click(localized(msg("common.cancel")))
  precondition(page().compactMap{($0 as? NSTextField)?.stringValue}.contains{$0.contains(title("cancel"))})
  click(title("export"));wait(1.5)
  guard let picker=NSApp.windows.compactMap({$0 as? NSOpenPanel}).first(where:{$0.isVisible}) else{fatalError("missing picker")}
  picker.cancel(nil);wait()
  click(title("close"));wait()
  var attempts=0
  center.openDiagnostics(choose:{ _,finish in
    attempts+=1
    finish(attempts==1 ? root.appendingPathComponent("missing"):root)
  })
  click(title("export"))
  precondition(page().compactMap{($0 as? NSTextField)?.stringValue}.contains{$0.contains(title("failed"))})
  click(title("export"))
  precondition(page().compactMap{($0 as? NSTextField)?.stringValue}.contains{$0.contains(title("done"))})
  click(title("clear"));click(title("clear"))
  precondition(page().compactMap{($0 as? NSTextField)?.stringValue}.contains{$0.contains(title("cleared"))})
  print("panel OK")
 }
}
