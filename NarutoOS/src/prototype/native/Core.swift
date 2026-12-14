import Foundation
import Darwin

@main struct NativeCore {
 static func main() {
    do { try run() }
    catch {
        let message: String
        if case ProtoError.failure(let detail) = error { message=detail }
        else { message=msg("ui.could_not_read_startup_data") }
        FileHandle.standardError.write(Data((localized(message,"zh-CN")+"\n").utf8))
        exit(1)
    }
 }
 static func run() throws {
    signal(SIGPIPE, SIG_IGN)
    let env = ProcessInfo.processInfo.environment
    guard let root = env["NARUTO_C_ROOT"], let project = env["NARUTO_C_PROJECT"], let electron = env["NARUTO_C_ELECTRON"], runtimeRootAllowed(root,project,env) else { throw ProtoError.failure(msg("ui.only_isolated_prototype_directories_are_allowed")) }
    try FileManager.default.createDirectory(atPath:root, withIntermediateDirectories:true, attributes:[.posixPermissions:0o700])
    guard URL(fileURLWithPath:root).resolvingSymlinksInPath().standardizedFileURL.path == root else {throw ProtoError.failure(msg("ui.the_isolated_path_must_not_contain_links"))}
    let lock = try roleLock(root,"core"); defer { close(lock) }
    let core = try CoreState(root: root, project: project, env: env)
    let vault = core.vault
    var offers = [String: CoreRecord]()
    var centerPID: Int32 = 0, centerRegistered = false, centerIntent = CoreRecord()
    var lastActivity = Date()
    func logEvent(_ kind:String,_ detail:String="") {
        let file=root+"/core-events.log"
        if let attributes=try? FileManager.default.attributesOfItem(atPath:file),
           let size=attributes[.size] as? NSNumber, size.intValue>256*1024 { try? Data().write(to:URL(fileURLWithPath:file)) }
        let line=ISO8601DateFormatter().string(from:Date())+" "+kind+(detail.isEmpty ? "" : " "+detail)+"\n"
        guard let data=line.data(using:.utf8) else { return }
        if FileManager.default.fileExists(atPath:file), let handle=FileHandle(forWritingAtPath:file) {
            handle.seekToEndOfFile(); handle.write(data); try? handle.close()
        } else { try? data.write(to:URL(fileURLWithPath:file)) }
    }

    func spawn(_ role: CoreRole, cacheOnly: Bool = false) throws -> Process {
        let preferences = core.current.preferences
        let process = Process()
        var childEnv = env
        childEnv["NARUTO_C_TOKEN"] = core.tokens[role.rawValue]
        childEnv["NARUTO_C_ROOT"] = root
        childEnv.removeValue(forKey: "ELECTRON_RUN_AS_NODE")
        childEnv["NARUTO_C_FLASH"] = preferences["flash"] as? String ?? "34"
        if role == .host {
            // Never inherit an old hook or rate when the current artifact is unavailable.
            for key in env.keys where key.hasPrefix("NARUTO_GSCALE_") ||
                    ["DYLD_INSERT_LIBRARIES", "NARUTO_C_SPEED", "NARUTO_SIGNAL_SWITCH"].contains(key) {
                childEnv.removeValue(forKey: key)
            }
            childEnv.removeValue(forKey:"NARUTO_C_CACHE_ONLY")
            if cacheOnly { childEnv["NARUTO_C_CACHE_ONLY"]="1" }
            process.executableURL=URL(fileURLWithPath:electron)
            process.arguments=env["NARUTO_C_PACKAGED"]=="1" ? [] : [project+"/dist/prototype/host.js"]
            // 游戏变速：开关开启且使用 Flash 34 时，向宿主进程树注入时间挂钩（仅 ppapi 子进程激活）。
            if !cacheOnly,(preferences["gameSpeed"] as? Bool)==true,(preferences["flash"] as? String ?? "34")=="34" {
                if let dylib = currentSpeedLibrary(project: project) {
                    childEnv["DYLD_INSERT_LIBRARIES"]=dylib
                    childEnv["NARUTO_GSCALE_MODE"]="sites"
                    childEnv["NARUTO_GSCALE_SITES"]="PepperFlashPlayer@1a7143,PepperFlashPlayer@1a70f5"
                    childEnv["NARUTO_GSCALE_RATE"]="2"
                    // 记忆倍率不直接作为启动档：核心恒以 1 倍启动，宿主在确认移动补丁
                    // 资源就绪后发信号恢复记忆档位，资源缺失或失配的会话保持 1 倍。
                    childEnv["NARUTO_GSCALE_START"]="1"

                    childEnv["NARUTO_SIGNAL_SWITCH"]="1"
                    childEnv["NARUTO_C_SPEED"]="1"
                }
            }
        } else {
            process.executableURL=URL(fileURLWithPath:env["NARUTO_C_CENTER_EXECUTABLE"] ?? project+"/dist/prototype/native/center")
            process.arguments=env["NARUTO_C_PACKAGED"]=="1" && env["NARUTO_C_FIXTURE"]=="1" ? ["--fixture-root",root] : []
        }
        process.environment=childEnv;process.standardInput=FileHandle.nullDevice
        if role == .host {
            // Keep the game host's stderr so renderer/plugin crashes are diagnosable.
            try? FileManager.default.createDirectory(atPath:root+"/host",withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
            for name in ["stdout.log","stderr.log"] { try? Data().write(to:URL(fileURLWithPath:root+"/host/"+name)) }
            if let handle=FileHandle(forWritingAtPath:root+"/host/stderr.log") { process.standardError=handle }
            if let handle=FileHandle(forWritingAtPath:root+"/host/stdout.log") { process.standardOutput=handle }
        } else {
            process.standardOutput=FileHandle.nullDevice;process.standardError=FileHandle.nullDevice
        }
        try process.run()
        return process
    }

    let executable = env["NARUTO_C_FIXTURE"] == "1" ? env["NARUTO_C_FIXTURE_EXECUTABLE"] ?? electron : electron
    let host = HostLifecycle(core: core, executable: executable, spawn: { try spawn(.host, cacheOnly: $0) }, log: logEvent)
    logEvent("core-start", "pid=\(getpid())")
    try host.recover()

    func snapshot(_ state: CoreContents, preferred: String? = nil) -> CoreRecord {
        let activity = state.batches.activity()
        return [
            "version": 1, "runtimeIdentity": env["NARUTO_C_RUNTIME_ID"] ?? project,
            "centerIntent": centerIntent, "revision": state.revision,
            "update": ["mode": host.updating, "handoff": host.handoff], "corePID": getpid(),
            "centerPID": alive(centerPID) ? centerPID : 0, "hostPID": alive(host.pid) ? host.pid : 0,
            "hostInstance": host.instance, "hostStopping": host.stopping, "reconciling": host.reconciling,
            "fixture": env["NARUTO_C_FIXTURE"] == "1", "profiles": state.catalog.views(activity, host: host),
            "preferences": state.preferences, "batches": state.batches.visible(preferred),
            "selectedByRegion": state.catalog.choices, "runtime": host.runtime, "gameCache": host.cacheSnapshot,
            "canCreateProfile": !host.reconciling, "runningAccountCount": activity.running.count
        ]
    }
    let view: CoreSnapshot = { snapshot($0) }

    func dispatch(_ request: CoreRequest, client: Int32) throws -> CoreRecord {
        let payload = request.payload
        switch request.command {
        case .snapshot:
            try host.reconcile()
        case .centerOpen:
            centerPID = try request.centerPID()
            centerRegistered = true
            return snapshot(core.current, preferred: payload["batchId"] as? String)
        case .centerClosed:
            if try request.centerPID() == centerPID {
                centerPID = 0
                centerRegistered = false
                centerIntent = [:]
                if host.updating { host.cancelUpdate(centerClosed: true) }
            }
            return [:]
        case .centerEnsure:
            if payload["page"] as? String == "settings" { centerIntent = ["id": UUID().uuidString, "page": "settings"] }
            if !host.updating {
                if alive(centerPID) {
                    if centerRegistered { kill(centerPID, SIGUSR1) }
                } else {
                    centerPID = try spawn(.center).processIdentifier
                    centerRegistered = false
                    logEvent("center-spawn", "pid=\(centerPID)")
                }
            }
        case .cacheQuery, .cacheClear:
            return try host.cacheRequest(request, snapshot: view)
        case .patch, .speedRate:
            return try core.preference(request, host: host.reservation, snapshot: view)
        case .importLocal, .create, .update, .select, .delete:
            return try core.catalog(request, host: host, snapshot: view)
        case .metadata, .reveal, .addManual, .edit, .remove:
            return try vault.manage(request.command.rawValue, payload)
        case .get:
            guard let id = payload["id"] as? String else { throw ProtoError.failure(msg("ui.missing_batch_id")) }
            guard let batch = try core.current.batches.find(id) else { return ["found": false] }
            return ["found": true, "batch": batch]
        case .start:
            try host.reconcile()
            let launch = try BatchRequest(payload)
            let batch = try core.start(launch, host: host, replyLimit: request.replyLimit, snapshot: view)
            logEvent("batch-start", "id=\(launch.id)")
            return batch
        case .prepare:
            return try host.prepare(limit: request.replyLimit, snapshot: view)
        case .quitHost:
            try host.quitForUpdate()
        case .cancel:
            host.cancelUpdate()
        case .handoff:
            try host.reportHandoff(payload)
            return [:]
        case .poll:
            return try host.poll(HostPoll(payload), peer: HostIdentity.peerPID(client), snapshot: view)
        case .closed:
            try host.closed(payload)
            return [:]
        case .list, .selectCredential:
            let current = (host.runtime["loginOperation"] as? CoreRecord)?["profileId"] as? String
            guard let operation = payload["operationId"] as? String, let origin = payload["origin"] as? String,
                  trustedCredentialOrigin(origin), core.current.batches.canLogin(operation, current: current)
            else { throw ProtoError.failure(msg("ui.no_valid_login_task")) }
            let records = try vault.read().filter { $0["origin"] as? String == origin }
            let now = Date().timeIntervalSince1970
            if request.command == .list {
                offers = offers.filter { ($0.value["expires"] as? Double ?? 0) > now }
                let id = UUID().uuidString
                offers[id] = ["operation": operation, "origin": origin,
                              "ids": records.compactMap { $0["id"] as? String }, "expires": now + 30]
                return ["records": records.map(vault.metadata), "offerId": id]
            }
            guard let id = payload["offerId"] as? String, let offer = offers.removeValue(forKey: id),
                  offer["operation"] as? String == operation, offer["origin"] as? String == origin,
                  (offer["expires"] as? Double ?? 0) > now,
                  (offer["ids"] as? [String] ?? []).contains(payload["id"] as? String ?? ""),
                  let record = records.first(where: { $0["id"] as? String == payload["id"] as? String })
            else { throw ProtoError.failure(msg("ui.selection_expired")) }
            return ["username": record["username"]!, "password": record["password"]!]
        case .stageSave, .needsSave:
            guard let operation = payload["operationId"] as? String, let origin = payload["origin"] as? String,
                  trustedCredentialOrigin(origin), core.current.batches.canSave(operation)
            else { throw ProtoError.failure(msg("ui.invalid_save_task")) }
            return try vault.manage(request.command.rawValue, payload)
        }
        return view(core.current)
    }

    let server=socket(AF_UNIX,SOCK_STREAM,0); guard server>=0 else { throw ProtoError.failure("socket") }
    let sock=socketPath(root);unlink(sock);var addr=address(sock)
    let result=withUnsafePointer(to:&addr) { $0.withMemoryRebound(to:sockaddr.self,capacity:1) { Darwin.bind(server,$0,socklen_t(MemoryLayout<sockaddr_un>.size)) } }
    guard result==0 else { throw ProtoError.failure("bind") };chmod(sock,0o600);listen(server,16)
    defer {close(server);unlink(sock)}
    try atomic(["pid":getpid(),"socket":sock],root+"/core-runtime.json")
    // Drain Foundation temporaries on idle ticks, successful requests and errors alike.
    func serveOne() throws -> Bool {
        try host.tick()
        var descriptor = pollfd(fd: server, events: Int16(POLLIN), revents: 0)
        if !alive(centerPID) && !alive(host.pid) && !host.hasCacheWork && Date().timeIntervalSince(lastActivity) > 8 {
            logEvent("core-idle-exit", "pid=\(getpid())")
            return false
        }
        if poll(&descriptor,1,500)<=0 {return true}
        let client=accept(server,nil,nil);if client<0 {return true}
        defer {close(client)}
        var uid:uid_t=0;var gid:gid_t=0
        guard getpeereid(client,&uid,&gid)==0 && uid==getuid() else {return true}
        guard (try? configureSocket(client, seconds:2)) != nil else {return true}
        let started = Date()
        defer { host.requestFinished(started: started) }
        do {
            let request = try CoreRequest(readLine(client), tokens: core.tokens)
            lastActivity = Date()
            let output = try dispatch(request, client: client)
            try writeLine(client, ["ok": true, "value": output], limit: request.replyLimit)
        } catch {
            let message: String
            if case ProtoError.failure(let detail) = error { message = detail }
            else { message = msg("ui.read_or_write_incomplete_original_data_was") }
            try? writeLine(client, ["ok": false, "message": localized(message, "zh-CN"),
                                    "messageRef": message, "code": messageCode(message)])
        }
        return true
    }
    while try autoreleasepool(invoking: serveOne) {}
 }
}
