import Foundation
import Darwin

// Drive the same storage and connection paths as the installed Center with
// synthetic locations and a real, non-packaged Core. No app bundle is needed.
@main struct PackagedInitializationFixture {
    enum Interruption: Error { case simulated }

    static func main() {
        do {
            try exercise()
        } catch Interruption.simulated {
            exit(42)
        } catch ProtoError.failure(let message) {
            print(messageCode(message))
            if CommandLine.arguments[1] == "receipt" {
                // Resolve the same keys as LauncherMain. This fixture has no UI.
                print(interfaceLanguage)
                print(localized(msg("ui.naruto_os_could_not_start")))
                print(localized(message))
            }
            exit(2)
        } catch {
            print("Unexpected startup error: \(error)")
            exit(3)
        }
    }

    static func exercise() throws {
        let env = ProcessInfo.processInfo.environment
        guard let project = env["NARUTO_C_PROJECT"], let root = env["NARUTO_C_ROOT"],
              root.hasPrefix(project + "/.test-artifacts/native-core-"),
              (root as NSString).lastPathComponent.hasPrefix("synthetic-"),
              env["NARUTO_C_FIXTURE"] == "1", CommandLine.arguments.count == 2 else { exit(9) }
        let mode = CommandLine.arguments[1]
        let pointer = (root as NSString).deletingLastPathComponent + "/data-location.json"
        var core: Process?
        defer {
            if let process = core, process.isRunning {
                process.terminate()
                process.waitUntilExit()
            }
        }
        try withPackagedStorage(pointer: pointer, initialRoot: root, checkpoint: { step in
            if String(describing: step) == mode { throw Interruption.simulated }
        }) { selected in
            guard selected == root else { exit(10) }
            let token = try connectPackagedCore(root: root, identity: "fixture", fixture: true) {
                guard mode != "probe" else { exit(11) }
                let process = Process()
                process.executableURL = URL(fileURLWithPath: project + "/dist/prototype/native/core")
                process.environment = env
                process.standardInput = FileHandle.nullDevice
                if mode == "receipt" {
                    process.standardOutput = FileHandle.nullDevice
                    process.standardError = FileHandle.nullDevice
                }
                try process.run()
                core = process
                if mode == "started" { throw Interruption.simulated }
            }
            let snapshot = try rpc(root, "center", token, "snapshot")
            guard (snapshot["profiles"] as? [[String: Any]]) != nil else { exit(12) }
            if mode == "receipt" {
                guard let id = env["NARUTO_C_TEST_BATCH_ID"], UUID(uuidString: id) != nil else { exit(15) }
                let lookup = try rpc(root, "center", token, "batch.get", ["id": id])
                let batch = try rpc(root, "center", token, "batch.start",
                                    ["requestId": id, "profileIds": ["missing-profile"]])
                let after = try rpc(root, "center", token, "snapshot")
                let result = try json(["lookup": lookup, "batch": batch, "state": after])
                print(String(decoding: result, as: UTF8.self))
            }
            // An answering process must not be replaced if identity differs.
            do {
                _ = try connectPackagedCore(root: root, identity: "another-build", fixture: true) { exit(13) }
                exit(14)
            } catch ProtoError.failure(let error) where messageCode(error) == "ui.quit_the_old_game_and_launch_center" {}
        }
    }
}
