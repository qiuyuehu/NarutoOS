import Foundation
import Darwin

enum DiagnosticError: Error { case unsafe }
enum SignalKind:String,Codable {
    case start, show, hide, sample, enhanced, stopped, hostExit, oom, crash
    case blur="window-blur",hostStart="host-start", closed="window-closed", focus="window-focus", load="game-loaded"
    case task="task-run", exit="task-closed", hung="window-unresponsive", recovered="window-responsive"
    case child="child-process-gone", renderer="render-process-gone", window="window-renderer-gone"
    case home200="br-home-200", home403="br-home-403", form="br-form", handoff="br-handoff"
    case server200="br-server-200", server403="br-server-403", game200="br-game-200", game403="br-game-403"
    case auth403="br-auth-403", session403="br-session-403", servers403="br-servers-403", unavailable="br-status-unavailable"
    case resumeArmed="br-resume-armed"
    case resumeManual="br-resume-manual"
    case resumeGuard="br-resume-guard"
    case resumeLayout="br-resume-layout"
    case resumeTitle="br-resume-title"
    case resumeLink="br-resume-link"
    case resumeOpen="br-resume-open"
    case loginAfter="br-login-aft"
    case serverLink="br-server-link"
    case passportUnknown="br-passport-unknown-403"
    case hintAuth403="br-page-hint-auth-403"
    case hintAuthUnavailable="br-page-hint-auth-unavailable"
    case hintSession403="br-page-hint-session-403"
    case hintSessionUnavailable="br-page-hint-session-unavailable"
    case hintServers403="br-page-hint-servers-403"
    case hintServersUnavailable="br-page-hint-servers-unavailable"
    case hintPassport403="br-page-hint-passport-unknown-403"
    case hintPassportUnavailable="br-page-hint-passport-unknown-unavailable"
    case dns="network-dns", timeout="network-timeout", tls="network-tls", other="network-other"
}
struct Usage:Codable {
    let cpuPercent:Int?
    let physicalMiB:Int
}
struct TracePoint:Codable {
    var time=Int(Date().timeIntervalSince1970)
    let event:SignalKind
    var center:Usage?
    var core:Usage?
    var host:Usage?
    var plugin:Usage?,gpu:Usage?,renderer:Usage?
    var gameSpeed:Bool?,localization:Bool?,assists:Bool?,flash:String?,rate:Int?
}

// Fixed children only. Reject links, special files and unbounded inputs before reading.
func diagnosticRead(_ path:String, limit:Int=524288, tail:Bool=false)throws -> Data {
    let fd=open(path,O_RDONLY|O_NOFOLLOW_ANY|O_NONBLOCK)
    if fd<0 && errno==ENOENT {return Data()}
    guard fd>=0 else{throw DiagnosticError.unsafe}
    let file=FileHandle(fileDescriptor:fd,closeOnDealloc:true)
    defer{try? file.close()}
    var info=stat()
    guard fstat(fd,&info)==0, info.st_mode & S_IFMT == S_IFREG,info.st_nlink==1,
          tail || info.st_size<=limit else{throw DiagnosticError.unsafe}
    if tail && info.st_size>limit {try file.seek(toOffset:UInt64(info.st_size-Int64(limit)))}
    return try file.read(upToCount:limit) ?? Data()
}
func stderrSignal(_ root:String)->TracePoint? {
    var info=stat()
    guard lstat(root+"/host/stderr.log",&info)==0 else{return nil}
    let stamp=Int(info.st_mtimespec.tv_sec)
    guard let data=try? diagnosticRead(root+"/host/stderr.log",limit:32768,tail:true) else{return nil}
    let text=String(decoding:data,as:UTF8.self)
    if text.contains("Out of memory") || text.contains("OOM killer"){return TracePoint(time:stamp,event:.oom)}
    if text.contains("Received signal") || text.contains("Segmentation fault"){return TracePoint(time:stamp,event:.crash)}
    return nil
}
func diagnosticSave(_ root:String,_ name:String,_ data:Data)throws {
    let dir=open(root,O_DIRECTORY|O_NOFOLLOW_ANY)
    guard dir>=0 else{throw DiagnosticError.unsafe}
    defer{close(dir)}
    let temp=".diag-"+UUID().uuidString
    let fd=openat(dir,temp,O_WRONLY|O_CREAT|O_EXCL,0o600)
    guard fd>=0 else{throw DiagnosticError.unsafe}
    defer{unlinkat(dir,temp,0)}
    let file=FileHandle(fileDescriptor:fd,closeOnDealloc:true)
    try file.write(contentsOf:data)
    try file.close()
    guard renameat(dir,temp,dir,name)==0 else{throw DiagnosticError.unsafe}
}
func preserveCrash(_ root:String) {
    guard let row=stderrSignal(root),let old=try? diagnosticRead(root+"/diagnostic-crash.json",limit:1024),
          let marker=try? diagnosticRead(root+"/diagnostic-cutoff",limit:16),
          row.time >= (marker.isEmpty ? 0:Int(String(decoding:marker,as:UTF8.self)) ?? Int.max) else{return}
    if !old.isEmpty {
        guard let prior=try? JSONDecoder().decode(TracePoint.self,from:old),Diagnostics.valid(prior),
              [.oom,.crash].contains(prior.event) else{return}
    }
    if let data=try? JSONEncoder().encode(row){
        try? diagnosticSave(root,"diagnostic-crash.json",data)
    }
}

final class Diagnostics {
    let root:String
    let queue=DispatchQueue(label:"local.diagnostics",qos:.utility)
    var points=[TracePoint]()
    var previous=[TracePoint]()
    var cutoff=0
    var fault=false
    var stored=Data()
    var baseline=[Int32:(UInt64,Double)]()
    var lastSample = -Double.infinity
    var enhancedUntil=0.0
    var core:Int32=0,host:Int32=0
    var runtime=[String:Any]()
    static let current="diagnostic-current.json", prior="diagnostic-prior.json"
    init(_ root:String){self.root=root}

    var timer:DispatchSourceTimer?
    func begin(){
        let clock=DispatchSource.makeTimerSource(queue:queue)
        clock.schedule(deadline:.now()+3,repeating:10,leeway:.seconds(1))
        clock.setEventHandler{[weak self] in self?.tick(ProcessInfo.processInfo.systemUptime)}
        timer=clock;clock.resume()
        queue.async {
            do {
                let marker=try diagnosticRead(self.root+"/diagnostic-cutoff", limit:16)
                if !marker.isEmpty {
                    guard let date=Int(String(decoding:marker,as:UTF8.self)),date>0 else{throw DiagnosticError.unsafe}
                    self.cutoff=date
                }
                let old=try diagnosticRead(self.root+"/"+Self.prior)
                if !old.isEmpty {self.previous=try Self.decode(old)}
                let data=try diagnosticRead(self.root+"/"+Self.current)
                self.stored=data
                if !data.isEmpty {
                    self.previous=try Self.decode(data)
                    try diagnosticSave(self.root,Self.prior,JSONEncoder().encode(self.previous))
                }
                self.append(.start)
            } catch {self.fault=true;self.append(.start)}
        }
    }
    static func decode(_ data:Data)throws->[TracePoint] {
        let rows=try JSONDecoder().decode([TracePoint].self,from:data)
        guard rows.count<=256,rows.allSatisfy(valid) else{throw DiagnosticError.unsafe}
        return rows
    }
    static func valid(_ row:TracePoint)->Bool {
        ["31","34"].contains(row.flash ?? "34") && (1...10).contains(row.rate ?? 1) &&
        row.time>=1577836800 && row.time<=Int(Date().timeIntervalSince1970)+60 &&
        [row.center,row.host,row.core,row.plugin,row.gpu,row.renderer].compactMap{$0}.allSatisfy {
            (0...1048576).contains($0.physicalMiB) && (0...25600).contains($0.cpuPercent ?? 0)
        }
    }
    func flag(_ key:String)->Bool? {
        guard let value=runtime[key] as? NSNumber,CFGetTypeID(value)==CFBooleanGetTypeID() else{return nil}
        return value.boolValue
    }
    func append(_ kind:SignalKind){
        var point=TracePoint(event:kind)
        if kind == .sample {
            point.center=usage(getpid());point.core=usage(core);point.host=usage(host)
            sampleChildren(&point)
            point.gameSpeed=flag("speedActive")
            point.assists=flag("assistsActive")
            point.localization=flag("localizationActive")
            if let flash=runtime["flash"] as? String,["31","34"].contains(flash){point.flash=flash}
            if let rate=runtime["rate"] as? Int,(1...10).contains(rate),flag("rate")==nil{point.rate=rate}
        }
        points.append(point)
        if points.count>256 {points.removeFirst()}
        if !fault {
            do{
                guard try diagnosticRead(root+"/"+Self.current)==stored else{throw DiagnosticError.unsafe}
                let bytes=try JSONEncoder().encode(points)
                try diagnosticSave(root,Self.current,bytes)
                stored=bytes
            }
            catch{fault=true}
        }
    }
    func usage(_ pid:Int32)->Usage? {
        var info=rusage_info_v2()
        guard pid>1,withUnsafeMutablePointer(to:&info,{ ptr in
            ptr.withMemoryRebound(to:rusage_info_t?.self,capacity:1){proc_pid_rusage(pid,RUSAGE_INFO_V2,$0)}
        })==0 else{return nil}
        let ticks=info.ri_user_time+info.ri_system_time,now=ProcessInfo.processInfo.systemUptime
        let old=baseline[pid]
        baseline[pid]=(ticks,now)
        var cpu:Int?
        if let (before,t)=old,ticks>=before,now-t>0.1 {
            var scale=mach_timebase_info_data_t()
            mach_timebase_info(&scale)
            cpu=min(25600,Int((Double(ticks-before)*Double(scale.numer)/Double(scale.denom)/(now-t)/1e7).rounded()))
        }
        return Usage(cpuPercent:cpu,physicalMiB:Int(info.ri_phys_footprint>>20))
    }
    func update(_ core:Int32,_ host:Int32,_ runtime:[String:Any]){
        // A cold x64 launch can report a PID long before the first Host poll.
        let ready=runtime["flash"] != nil
        if host>0 && ready && (host != self.host || self.runtime["flash"] == nil) {
            queue.asyncAfter(deadline:.now()+5){[weak self] in
                guard let self=self,self.host==host,self.runtime["flash"] != nil else{return}
                let now=ProcessInfo.processInfo.systemUptime
                if now-self.lastSample>4 || self.points.last(where:{$0.event == .sample})?.plugin==nil {
                    self.append(.sample)
                    self.lastSample=now
                }
            }
        }
        self.host=host;self.core=core;self.runtime=runtime
    }
    func tick(_ now:Double){
        if enhancedUntil>0 && now>=enhancedUntil {enhancedUntil=0;append(.stopped)}
        if now-lastSample >= (enhancedUntil>now ? 9 : 59) {
            lastSample=now;append(.sample)
        }
    }
    func clear()throws {
        let dir=open(root,O_DIRECTORY|O_NOFOLLOW_ANY)
        guard dir>=0 else{throw DiagnosticError.unsafe}
        defer{close(dir)}
        let names=[Self.current,Self.prior,"diagnostic-crash.json"]
        for name in names {
            let data=try diagnosticRead(root+"/"+name)
            if !data.isEmpty {
                if name=="diagnostic-crash.json" {
                    let row=try JSONDecoder().decode(TracePoint.self,from:data)
                    guard Self.valid(row),[.oom,.crash].contains(row.event) else{throw DiagnosticError.unsafe}
                } else {_=try Self.decode(data)}
            }
        }
        let marker=try diagnosticRead(root+"/diagnostic-cutoff",limit:16)
        if !marker.isEmpty && Int(String(decoding:marker,as:UTF8.self)) != cutoff {throw DiagnosticError.unsafe}
        let date=Int(Date().timeIntervalSince1970)+1
        try diagnosticSave(root,"diagnostic-cutoff",Data(String(date).utf8))
        cutoff=date
        for name in names {
            if unlinkat(dir,name,0) != 0 && errno != ENOENT {throw DiagnosticError.unsafe}
        }
        previous=[];points=[];baseline=[:];fault=false;stored=Data()

    }
}

extension Diagnostics {
    func sampleChildren(_ point:inout TracePoint){
        guard host>1 else{return}
        var ids=[Int32](repeating:0,count:256)
        let count=proc_listchildpids(host,&ids,1024)
        guard count>0,count<256 else{return}
        var groups=[String:[Usage]]()
        for id in ids.prefix(Int(count)) where id>1 {
            var buffer=[CChar](repeating:0,count:4096)
            guard proc_pidpath(id,&buffer,4096)>0 else{continue}
            let name=String(cString:buffer)
            for role in ["GPU","Plugin","Renderer"] where name.hasSuffix(" Helper ("+role+")") {
                if let item=usage(id){groups[role,default:[]].append(item)}
            }
        }
        func total(_ role:String)->Usage? {
            guard let items=groups[role] else{return nil}
            let cpu=items.compactMap{$0.cpuPercent}
            return Usage(cpuPercent:cpu.count==items.count ? cpu.reduce(0,+):nil,
                         physicalMiB:items.map{$0.physicalMiB}.reduce(0,+))
        }
        point.gpu=total("GPU");point.plugin=total("Plugin");point.renderer=total("Renderer")
        baseline=baseline.filter{ids.contains($0.key) || [core,host,getpid()].contains($0.key)}
    }
}
