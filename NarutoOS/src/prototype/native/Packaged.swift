import AppKit
import Foundation
import Darwin

private let invalidLocation = ProtoError.failure(msg("ui.invalid_startup_data_location_reinstall_existing_data"))
private let invalidDirectory = ProtoError.failure(msg("ui.invalid_startup_data_directory_original_data_was"))
private let missingManagement = ProtoError.failure(msg("ui.original_startup_data_not_found_reinstall_existing"))
private let unreadable = ProtoError.failure(msg("ui.could_not_read_startup_data"))

// Only ENOENT means absent. In particular a broken link, a directory in place
// of a file or a permission error cannot authorize a new installation.
private func ownedItem(_ path: String, directory: Bool = false) throws -> stat? {
    var info = stat()
    guard lstat(path, &info) == 0 else {
        if errno == ENOENT { return nil }
        throw unreadable
    }
    guard info.st_uid == getuid(),
          (info.st_mode & mode_t(S_IFMT)) == mode_t(directory ? S_IFDIR : S_IFREG)
    else { throw directory ? invalidDirectory : unreadable }
    return info
}

private func directoryIdentity(_ path: String) throws -> String {
    guard path.hasPrefix("/"), !path.utf8.contains(0),
          URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path == path,
          let info = try ownedItem(path, directory: true) else { throw invalidDirectory }
    return "\(info.st_dev)-\(info.st_ino)-\(info.st_birthtimespec.tv_sec)-\(info.st_birthtimespec.tv_nsec)"
}

private func readLocation(_ path: String) throws -> [String: Any]? {
    guard try ownedItem(path) != nil else { return nil }
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)) else { throw unreadable }
    guard let location = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let root = location["root"] as? String, root.hasPrefix("/"), !root.utf8.contains(0)
    else { throw invalidLocation }
    return location
}

enum InitializationStep { case reserved, directoryCreated, bound, managementWritten, connected }

// This path is shared by the installed Center and the isolated startup tests.
// The root field stays readable by previous versions and by the early language
// selector. Only a new, absent default directory may receive a reservation.
func withPackagedStorage(pointer: String, initialRoot: String,
                         checkpoint: (InitializationStep) throws -> Void = { _ in },
                         connect: (String) throws -> Void) throws {
    let files = FileManager.default
    let parent = (pointer as NSString).deletingLastPathComponent
    try files.createDirectory(atPath: parent, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let reservation = "new-v1-" + (try directoryIdentity(parent))
    let lock = open(parent, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
    guard lock >= 0 else { throw unreadable }
    defer { close(lock) }
    guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { throw ProtoError.failure(msg("ui.this_role_is_already_running")) }

    let root: String
    var marker: String?
    if let location = try readLocation(pointer) {
        guard let path = location["root"] as? String else { throw invalidLocation }
        root = path
        if let pending = location["initializing"] {
            guard root == initialRoot, let value = pending as? String else { throw invalidLocation }
            marker = value
        }
    } else {
        guard try ownedItem(initialRoot, directory: true) == nil else { throw invalidLocation }
        root = initialRoot
        marker = reservation
        try atomic(["root": root, "initializing": reservation], pointer)
        try checkpoint(.reserved)
    }

    if marker == reservation {
        if try ownedItem(root, directory: true) == nil {
            try files.createDirectory(atPath: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            try checkpoint(.directoryCreated)
        }
        let binding = "data-v1-" + (try directoryIdentity(root))
        guard try files.contentsOfDirectory(atPath: root).isEmpty else { throw invalidDirectory }
        try atomic(["root": root, "initializing": binding], pointer)
        marker = binding
        try checkpoint(.bound)
    }
    let binding = "data-v1-" + (try directoryIdentity(root))
    guard marker == nil || marker == binding else { throw invalidLocation }
    let management = root + "/management.json"
    if try ownedItem(management) != nil {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: management)) else { throw unreadable }
        _ = try validatedManagement(data)
    } else {
        guard marker == binding, try files.contentsOfDirectory(atPath: root).isEmpty else { throw missingManagement }
        // Seed before launching Core. No logs, role locks or capability files
        // can make an interrupted, not-yet-seeded directory ambiguous.
        try atomic(initialManagement(), management)
        try checkpoint(.managementWritten)
    }
    try connect(root)
    if let marker = marker {
        try checkpoint(.connected)
        guard var current = try readLocation(pointer), current["root"] as? String == root,
              current["initializing"] as? String == marker,
              try directoryIdentity(root) == String(marker.dropFirst("data-v1-".count)),
              try ownedItem(management) != nil else { throw invalidLocation }
        current.removeValue(forKey: "initializing")
        try atomic(current, pointer)
    }
}

func connectPackagedCore(root: String, identity: String, fixture: Bool, start: () throws -> Void) throws -> String {
    let credentials = root + "/capabilities.json"
    func connect() throws -> String {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: credentials)),
              let tokens = (try? JSONSerialization.jsonObject(with: data)) as? [String: String],
              let token = tokens["center"], !token.isEmpty else { throw unreadable }
        let state = try rpc(root, "center", token, "snapshot")
        guard state["runtimeIdentity"] as? String == identity, state["fixture"] as? Bool == fixture else {
            throw ProtoError.failure(msg("ui.quit_the_old_game_and_launch_center"))
        }
        return token
    }
    do {
        if try ownedItem(credentials) != nil { return try connect() }
        // A first launch has no token yet. Do not start a second Core if the
        // original socket still answers but its credentials have disappeared.
        let socket = try connectSocket(root)
        close(socket)
        throw unreadable
    } catch ProtoError.failure(let detail) where messageCode(detail) == "error.coreDisconnected" {
        try start()
    }
    for _ in 0..<40 {
        if try ownedItem(credentials) != nil {
            do { return try connect() }
            catch ProtoError.failure(let detail) where messageCode(detail) == "error.coreDisconnected" {}
        }
        Thread.sleep(forTimeInterval: 0.1)
    }
    throw ProtoError.failure(msg("ui.startup_incomplete_original_data_was_kept_try"))
}

// The installed application's executable is the center itself, not a short-lived wrapper.
func configurePackagedCenter() throws {
    guard Bundle.main.bundleIdentifier == "cn.youye.naruto-os" else { return }
    guard let resources=Bundle.main.resourceURL,let executable=Bundle.main.executableURL else {throw ProtoError.failure(msg("ui.app_files_are_incomplete_please_reinstall"))}
    let project=resources.appendingPathComponent("app").path
    let arguments=CommandLine.arguments
    var config=ProcessInfo.processInfo.environment
    for key in Array(config.keys) where key.hasPrefix("NARUTO_C_") || key == "ELECTRON_RUN_AS_NODE" || key == "NODE_OPTIONS" {config.removeValue(forKey:key);unsetenv(key)}
    let game=Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/Naruto OS 游戏.app/Contents/MacOS/Naruto OS 游戏").path
    let core = project + "/dist/prototype/native/core"
    guard FileManager.default.isExecutableFile(atPath: core), FileManager.default.isExecutableFile(atPath: game),
          let data = try? Data(contentsOf: URL(fileURLWithPath: project + "/build-info.json")),
          let build = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let buildID = build["buildID"] as? String, !buildID.isEmpty else {
        throw ProtoError.failure(msg("ui.app_build_information_missing_please_reinstall"))
    }
    let identity=(Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? "")+":"+buildID+":"+project
    config["NARUTO_C_PACKAGED"]="1";config["NARUTO_C_PROJECT"]=project
    config["NARUTO_C_ELECTRON"]=game;config["NARUTO_C_CENTER_EXECUTABLE"]=executable.path;config["NARUTO_C_RUNTIME_ID"]=identity
    func connect(_ root: String, fixture: Bool) throws {
        config["NARUTO_C_ROOT"] = root
        config["NARUTO_C_FIXTURE"] = fixture ? "1" : "0"
        let token = try connectPackagedCore(root: root, identity: identity, fixture: fixture) {
            let process=Process();process.executableURL=URL(fileURLWithPath:core);process.environment=config
            process.standardInput=FileHandle.nullDevice;process.standardOutput=FileHandle.nullDevice;process.standardError=FileHandle.nullDevice
            try process.run()
        }
        config["NARUTO_C_TOKEN"] = token
    }
    if let index=arguments.firstIndex(of:"--fixture-root"),index+1<arguments.count {
        let root=URL(fileURLWithPath:arguments[index+1]).standardizedFileURL.path
        guard URL(fileURLWithPath:root).lastPathComponent.hasPrefix("native-core-package-check-"),URL(fileURLWithPath:root).deletingLastPathComponent().lastPathComponent==".test-artifacts",URL(fileURLWithPath:root).resolvingSymlinksInPath().standardizedFileURL.path==root else {throw ProtoError.failure(msg("ui.invalid_test_data_directory"))}
        try FileManager.default.createDirectory(atPath:root,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        _ = try directoryIdentity(root)
        let marker=root+"/package-fixture.json"
        if FileManager.default.contents(atPath:marker)==nil {
            guard try FileManager.default.contentsOfDirectory(atPath:root).isEmpty else {throw ProtoError.failure(msg("ui.test_directory_must_be_empty_existing_data"))}
            try atomic(["fixture":true],marker)
        }
        guard let data=FileManager.default.contents(atPath:marker),let value=try? JSONSerialization.jsonObject(with:data) as? [String:Bool],value["fixture"]==true else {throw ProtoError.failure(msg("ui.invalid_test_directory_marker"))}
        if let data=try? Data(contentsOf:URL(fileURLWithPath:packagedLocationFile())),let value=try? JSONSerialization.jsonObject(with:data) as? [String:Any],value["root"] as? String==root {throw ProtoError.failure(msg("ui.test_mode_cannot_use_production_data"))}
        try connect(root, fixture: true)
    } else {
        try withPackagedStorage(pointer: packagedLocationFile(), initialRoot: defaultPackagedRoot()) {
            try connect($0, fixture: false)
        }
    }
    for (key,value) in config {setenv(key,value,1)}
}
