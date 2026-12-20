import Foundation
import Darwin

@main struct Probe {
 static func main() throws {
    let args=CommandLine.arguments,root=args[1]
    let url=URL(fileURLWithPath:root)
    precondition(url.resolvingSymlinksInPath().path==root &&
                 url.deletingLastPathComponent().path==FileManager.default.currentDirectoryPath+"/.test-artifacts" &&
                 ["native-core-diagnostics-","native-core-perf-"].contains(where:{url.lastPathComponent.hasPrefix($0)}))
    let d=Diagnostics(root)
    d.begin();d.queue.sync{}
    precondition(!d.fault)
    if args.count>2 && args[2]=="measure" {
        d.timer?.cancel()
        let enhanced=args[3]=="enhanced"
        d.enhancedUntil=enhanced ? 600:0
        var bytes=0,writes=0
        let start=clock()
        for second in stride(from:0,to:600,by:10){
            let count=d.points.count
            d.tick(Double(second))
            if count != d.points.count {writes+=1;bytes+=d.stored.count}
        }
        let ms=Double(clock()-start)*1000/Double(CLOCKS_PER_SEC)
        precondition(writes==(enhanced ? 60:10))
        print(args[3],"600 simulated seconds",writes,"sample writes",bytes,"bytes",ms,"CPU ms",d.usage(getpid())!.physicalMiB,"MiB")
        return
    }
    if args.count>2 {
        d.queue.sync {
            d.host=getppid()
            if args[2]=="enhanced" {d.enhancedUntil=ProcessInfo.processInfo.systemUptime+600}
        }
        while getppid()>1 {sleep(1)}
        return
    }
    d.timer?.cancel()
    let cold=root+"/cold"
    try FileManager.default.createDirectory(atPath:cold,withIntermediateDirectories:false)
    let late=Diagnostics(cold)
    late.update(0,getpid(),[:])
    late.queue.asyncAfter(deadline:.now()+1){
        late.update(0,getpid(),["flash":"34"])
    }
    sleep(7)
    late.queue.sync {
        precondition(late.points.count==1 && late.points.first?.flash=="34" && late.points.first?.host != nil)
    }
    d.runtime=["rate":true,"flash":"SECRET","speedActive":1,"assistsActive":["SECRET"]]
    d.tick(1)
    precondition(d.points.last?.rate==nil && d.points.last?.gameSpeed==nil && d.points.last?.assists==nil && d.points.last?.flash==nil)
    d.runtime=["rate":3,"flash":"34","speedActive":true]
    d.tick(11);d.tick(61)
    precondition(d.points.count==3 && d.points.last?.host==nil && d.points.last?.center != nil)
    d.enhancedUntil=661
    for t in stride(from:71,through:661,by:10){d.tick(Double(t))}
    precondition(d.enhancedUntil==0 && d.points.last?.event == .stopped)
    let fm=FileManager.default
    try fm.createDirectory(atPath:root+"/host",withIntermediateDirectories:false)
    func put(_ name:String,_ value:String)throws{try Data(value.utf8).write(to:URL(fileURLWithPath:root+"/"+name))}
    let fmt=ISO8601DateFormatter()
    fmt.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
    let date=fmt.string(from:Date())
    try put("host/events.log","""
    {"time":"\(date)","kind":"network-dns","nested":{"account":"SECRET","Cookie":"SECRET"}}
    {"time":"\(date)","kind":"br-home-200","url":"SECRET"}
    {"time":"\(date)","kind":"br-home-403","url":"SECRET"}
    {"time":"\(date)","kind":"br-server-200","url":"SECRET"}
    {"time":"\(date)","kind":"br-server-403","url":"SECRET"}
    {"time":"\(date)","kind":"br-auth-403","url":"SECRET"}
    {"time":"\(date)","kind":"br-session-403","url":"SECRET"}
    {"time":"\(date)","kind":"br-servers-403","url":"SECRET"}
    {"time":"\(date)","kind":"br-form","url":"SECRET"}
    {"time":"\(date)","kind":"br-handoff","url":"SECRET"}
    {"time":"\(date)","kind":"br-status-unavailable","url":"SECRET"}
    {"time":"\(date)","kind":"br-game-200","url":"SECRET"}
    {"time":"\(date)","kind":"br-game-403","url":"SECRET"}
    {"time":"\(date)","kind":"br-resume-armed","url":"SECRET"}
    {"time":"\(date)","kind":"br-resume-manual","url":"SECRET"}
    {"time":"\(date)","kind":"br-resume-guard","url":"SECRET"}
    {"time":"\(date)","kind":"br-resume-layout","url":"SECRET"}
    {"time":"\(date)","kind":"br-resume-title","url":"SECRET"}
    {"time":"\(date)","kind":"br-resume-link","url":"SECRET"}
    {"time":"\(date)","kind":"br-resume-open","url":"SECRET"}
    {"time":"\(date)","kind":"br-login-aft","url":"SECRET"}
    {"time":"\(date)","kind":"br-server-link","url":"SECRET"}
    {"time":"\(date)","kind":"br-passport-unknown-403","url":"SECRET"}
    {"time":"\(date)","kind":"br-page-hint-auth-403","url":"SECRET"}
    {"time":"\(date)","kind":"br-page-hint-auth-unavailable","url":"SECRET"}
    {"time":"\(date)","kind":"br-page-hint-session-403","url":"SECRET"}
    {"time":"\(date)","kind":"br-page-hint-session-unavailable","url":"SECRET"}
    {"time":"\(date)","kind":"br-page-hint-servers-403","url":"SECRET"}
    {"time":"\(date)","kind":"br-page-hint-servers-unavailable","url":"SECRET"}
    {"time":"\(date)","kind":"br-page-hint-passport-unknown-403","url":"SECRET"}
    {"time":"\(date)","kind":"br-page-hint-passport-unknown-unavailable","url":"SECRET"}
    {"time":"\(date)","kind":"br-SECRET","url":"SECRET"}
    {"time":"\(date)","kind":"SECRET"}
    {"time":"\(date)","kind":["SECRET"]}
    {"time":"2020-01-01T00:00:00.000Z","kind":"window-focus"}
    """)
    try put("host/stderr.log","Received signal SECRET")
    preserveCrash(root)
    let previousFile=root+"/"+Diagnostics.current
    var rows=try JSONSerialization.jsonObject(with:Data(contentsOf:URL(fileURLWithPath:previousFile))) as! [[String:Any]]
    rows[0]["unknown"]=["url":"https://SECRET.invalid","token":"SECRET"]
    try JSONSerialization.data(withJSONObject:rows).write(to:URL(fileURLWithPath:previousFile))
    let next=Diagnostics(root)
    next.begin();next.queue.sync{};next.timer?.cancel()
    precondition(next.previous.count==d.points.count)
    try next.export(.blackScreen,to:URL(fileURLWithPath:root))
    try next.clear()
    preserveCrash(root)
    precondition(!fm.fileExists(atPath:root+"/diagnostic-crash.json"))
    let after=Diagnostics(root)
    after.begin();after.queue.sync{};after.timer?.cancel()
    let value=try JSONSerialization.jsonObject(with:after.report(.other)) as! [String:Any]
    precondition((value["hostEvents"] as? [Any])?.isEmpty==true && value["stderrSignal"]==nil)
    sleep(1)
    try put("host/stderr.log","Out of memory SECRET")
    preserveCrash(root)
    precondition(fm.fileExists(atPath:root+"/diagnostic-crash.json"))
    try fm.createSymbolicLink(atPath:root+"/"+Diagnostics.prior,withDestinationPath:root+"/host/events.log")
    do{try after.clear();fatalError()}catch{}
    precondition(fm.fileExists(atPath:root+"/"+Diagnostics.current))
    do{try after.export(.other,to:URL(fileURLWithPath:root+"/missing"));fatalError()}catch{}
    // Fail only after a partial ZIP is visible in the destination.
    enum WriteFailure:Error {case interrupted}
    func entries()throws->Set<String>{Set(try fm.contentsOfDirectory(atPath:root))}
    let before=try entries()
    let original=url.appendingPathComponent(before.first{$0.hasSuffix(".zip")}!)
    let savedArchive=try Data(contentsOf:original)
    do {
        try after.export(.other,to:url){file,bytes in
            precondition(bytes.count>32)
            let prefix=bytes.prefix(32)
            try file.write(contentsOf:prefix)
            let added=try entries().subtracting(before)
            precondition(added.count==1 && added.first!.hasSuffix(".zip"))
            let partial=try Data(contentsOf:url.appendingPathComponent(added.first!))
            precondition(partial==prefix)
            throw WriteFailure.interrupted
        }
        fatalError("Partial archive write unexpectedly succeeded")
    } catch WriteFailure.interrupted {}
    let remaining=try entries()
    precondition(remaining==before)
    let preserved=try Data(contentsOf:original)
    precondition(preserved==savedArchive)
    try after.export(.other,to:url)
    let retried=try Data(contentsOf:original)
    precondition(retried==savedArchive)
    let link=root+"/linked"
    try fm.createSymbolicLink(atPath:link,withDestinationPath:root)
    do{try after.export(.other,to:URL(fileURLWithPath:link));fatalError()}catch{}
    try fm.removeItem(atPath:root+"/"+Diagnostics.prior) // Only the synthetic link created above.
    for bad in ["[{\"event\":\"sample\",\"time\":true}]",String(repeating:"x",count:524289)] {
        try put(Diagnostics.current,bad)
        let probe=Diagnostics(root)
        probe.begin();probe.queue.sync{};probe.timer?.cancel()
        let saved=try String(contentsOfFile:root+"/"+Diagnostics.current,encoding:.utf8)
        precondition(probe.fault && saved==bad)
    }
 }
}
