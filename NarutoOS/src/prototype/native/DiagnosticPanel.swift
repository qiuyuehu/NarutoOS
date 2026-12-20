import AppKit

extension Center {
 func selectDiagnosticFolder(_ prompt:String,_ finish:@escaping(URL?)->Void){
  let picker=NSOpenPanel()
  picker.canChooseFiles=false;picker.canChooseDirectories=true;picker.allowsMultipleSelection=false
  picker.prompt=prompt
  picker.beginSheetModal(for:window){answer in finish(answer == .OK ? picker.url:nil)}
 }
 func openDiagnostics(_ issue:Issue = .other,_ result:String = "",choose:((String,@escaping(URL?)->Void)->Void)?=nil){
  guard window.attachedSheet==nil else{return}
  let store=diagnostics
  store.queue.async {
   var active=store.enhancedUntil>ProcessInfo.processInfo.systemUptime
   let failed=store.fault
   DispatchQueue.main.async {
    guard self.window.attachedSheet==nil else{return}
    func t(_ key:String)->String{localized(msg("diag."+key))}
    let panel=NSAlert()
    panel.messageText=t("title")
    func summary()->String{[result.isEmpty ? "" : t(result),failed ? t("history"):"",
      self.hostPid>0 ? t("running"):t("idle"),t("scope")].filter{!$0.isEmpty}.joined(separator:"\n\n")}
    let choices=NSPopUpButton(frame:NSRect(x:0,y:0,width:280,height:28))
    choices.addItems(withTitles:Issue.allCases.map{t($0.rawValue)})
    choices.selectItem(at:Issue.allCases.firstIndex(of:issue) ?? 0)
    panel.accessoryView=choices
    for key in ["export",active ? "stop":"start","clear","close"] {panel.addButton(withTitle:t(key))}
    func refresh(){
     store.queue.async {
      let last=store.points.last{$0.event == .sample}
      let enabled=store.enhancedUntil>ProcessInfo.processInfo.systemUptime
      let connected=store.host>0
      let rows=[("Center",last?.center),("Core",last?.core),("Host",connected ? last?.host:nil),
                ("Renderer",connected ? last?.renderer:nil),("GPU",connected ? last?.gpu:nil),("Plugin",connected ? last?.plugin:nil)]
      let metrics=rows.map {name,value in
       name+"   "+(value?.cpuPercent.map{String($0)+"%"} ?? "—")+"   "+(value.map{String($0.physicalMiB)+" MiB"} ?? "—")
      }.joined(separator:"\n")
      DispatchQueue.main.async {
       active=enabled
       panel.buttons[1].title=t(enabled ? "stop":"start")
       panel.informativeText=summary()+"\n\nCPU  ·  MiB  (— "+t("missing")+")\n"+metrics
       panel.layout()
      }
     }
    }
    panel.informativeText=summary()+String(repeating:"\n",count:9)
    refresh()
    let timer=Timer(timeInterval:2,repeats:true){_ in refresh()}
    RunLoop.main.add(timer,forMode:.common)
    panel.beginSheetModal(for:self.window){response in
     timer.invalidate()
     let selected=Issue.allCases[choices.indexOfSelectedItem]
     func again(_ key:String){DispatchQueue.main.async{self.openDiagnostics(selected,key,choose:choose)}}
     switch response {
     case .alertFirstButtonReturn:
      let select=choose ?? self.selectDiagnosticFolder
      select(t("export")){url in
       guard let url=url else{again("cancel");return}
       store.queue.async {
        do{try store.export(selected,to:url);again("done")}catch{again("failed")}
       }
      }
     case .alertSecondButtonReturn:
      store.queue.async {
       store.enhancedUntil=active ? 0:ProcessInfo.processInfo.systemUptime+600
       store.append(active ? .stopped:.enhanced)
       again(active ? "off":"on")
      }
     case .alertThirdButtonReturn:
      let confirm=NSAlert()
      confirm.messageText=t("confirm")
      confirm.addButton(withTitle:localized(msg("common.cancel")))
      confirm.addButton(withTitle:t("clear"))
      confirm.beginSheetModal(for:self.window){answer in
       guard answer == .alertSecondButtonReturn else{again("cancel");return}
       store.queue.async {do{try store.clear();again("cleared")}catch{again("failed")}}
      }
     default:break
     }
    }
   }
  }
 }
}
