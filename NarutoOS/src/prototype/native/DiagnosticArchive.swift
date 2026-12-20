import Foundation
import Darwin

enum Issue:String,CaseIterable,Codable {case other,blackScreen,frozen,login,unexpectedExit,memory}
struct DiagnosticReport:Encodable {
    let issue:Issue
    let version:String
    let macOS:String
    let architecture:String
    let missingFields="Unavailable, including first CPU reading"
    let historyFailed:Bool
    let previous,current:[TracePoint]
    let hostEvents:[TracePoint]?
    let stderrSignal:SignalKind?
    let priorSignal:TracePoint?
}

extension Diagnostics {
    func hostEvents(_ since:Int)throws->[TracePoint] {
        let data=try diagnosticRead(root+"/host/events.log",limit:131072,tail:true)
        let formatter=ISO8601DateFormatter()
        formatter.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
        let allowed:Set<SignalKind>=[.hostStart,.closed,.focus,.blur,.load,.task,.exit,.hung,.recovered,
                                      .child,.renderer,.window,.dns,.timeout,.tls,.other,
                                      .home200,.home403,.form,.handoff,.server200,.server403,.game200,.game403,
                                      .auth403,.session403,.servers403,.unavailable,
                                      .resumeArmed,.resumeManual,.resumeGuard,.resumeLayout,.resumeTitle,.resumeLink,.resumeOpen,
                                      .loginAfter,.serverLink,.passportUnknown,.hintAuth403,
                                      .hintAuthUnavailable,.hintSession403,.hintSessionUnavailable,.hintServers403,
                                      .hintServersUnavailable,.hintPassport403,.hintPassportUnavailable]
        return data.split(separator:10).suffix(512).compactMap{line in
            guard line.count<4096,let row=(try? JSONSerialization.jsonObject(with:line)) as? [String:Any],
                  let name=row["kind"] as? String,let kind=SignalKind(rawValue:name),allowed.contains(kind),
                  let timestamp=row["time"] as? String,timestamp.count==24,
                  let date=formatter.date(from:timestamp),formatter.string(from:date)==timestamp else{return nil}
            let item=TracePoint(time:Int(date.timeIntervalSince1970),event:kind)
            return item.time>=since && Self.valid(item) ? item:nil
        }
    }
    func report(_ issue:Issue)throws->Data {
        let os=ProcessInfo.processInfo.operatingSystemVersion
        let version=Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? ""
        let since=max(cutoff,previous.first?.time ?? points.first?.time ?? Int(Date().timeIntervalSince1970))
        var prior:TracePoint?
        let saved=try diagnosticRead(root+"/diagnostic-crash.json",limit:1024)
        if !saved.isEmpty {
            let row=try JSONDecoder().decode(TracePoint.self,from:saved)
            guard Self.valid(row),[.crash,.oom].contains(row.event) else{throw DiagnosticError.unsafe}
            if row.time>=since {prior=TracePoint(time:row.time,event:row.event)}
        }
        #if arch(arm64)
        let arch="arm64"
        #else
        let arch="x86_64"
        #endif
        let report=DiagnosticReport(issue:issue,
            version:version.range(of:"^[0-9]{1,3}[.][0-9]{1,3}[.][0-9]{1,3}$",options:.regularExpression) != nil ? version:"unknown",
            macOS:"\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)",architecture:arch,
            historyFailed:fault,previous:previous.filter{$0.time>=cutoff},current:points.filter{$0.time>=cutoff},hostEvents:try? hostEvents(since),
            stderrSignal:stderrSignal(root).flatMap{$0.time>=since ? $0.event:nil},priorSignal:prior)
        return try JSONEncoder().encode(report)
    }
    func export(_ issue:Issue,to directory:URL,
                writeArchive:(FileHandle,Data)throws->Void = {try $0.write(contentsOf:$1)})throws {
        let data=try report(issue)
        let fm=FileManager.default
        let work=fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at:work,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        defer{try? fm.removeItem(at:work)}
        try data.write(to:work.appendingPathComponent("report.json"),options:.withoutOverwriting)
        let process=Process()
        process.executableURL=URL(fileURLWithPath:"/usr/bin/zip")
        process.currentDirectoryURL=work
        process.environment=[:]
        process.arguments=["-Xq","report.zip","report.json"]
        try process.run();process.waitUntilExit()
        guard process.terminationStatus==0 else{throw DiagnosticError.unsafe}
        let bytes=try Data(contentsOf:work.appendingPathComponent("report.zip"))
        let dir=open(directory.path,O_DIRECTORY|O_NOFOLLOW_ANY)
        guard dir>=0 else{throw DiagnosticError.unsafe}
        defer{close(dir)}
        let name="NarutoOS-Diagnostics-"+UUID().uuidString+".zip"
        let fd=openat(dir,name,O_WRONLY|O_CREAT|O_EXCL,0o600)
        guard fd>=0 else{throw DiagnosticError.unsafe}
        let file=FileHandle(fileDescriptor:fd,closeOnDealloc:true)
        do{try writeArchive(file,bytes);try file.close()}
        catch{unlinkat(dir,name,0);throw error}
    }
}
