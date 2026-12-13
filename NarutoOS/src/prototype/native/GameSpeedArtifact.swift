import CryptoKit
import Foundation

private struct SpeedArtifact: Decodable {
    let intel: Bool
    let id: String
    let status: String
    let sha256: String
}

// The staged Intel library has its own digest after signing. Both layouts use
// exactly the same relative path and never search the former assets directory.
func currentSpeedLibrary(project: String) -> String? {
    let directory = URL(fileURLWithPath: project).appendingPathComponent("dist/prototype/native")
    func regularFile(_ url: URL) -> Data? {
        guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { return nil }
        return try? Data(contentsOf: url)
    }
    guard let data = regularFile(directory.appendingPathComponent("game-speed.json")),
          let record = try? JSONDecoder().decode(SpeedArtifact.self, from: data),
          record.status == "ready",
          UUID(uuidString: record.id)?.uuidString.lowercased() == record.id else { return nil }
    #if NARUTO_INTEL_TEST
    guard record.intel else { return nil }
    #else
    guard !record.intel else { return nil }
    #endif
    let folder = directory.appendingPathComponent("speed-" + record.id)
    let file = folder.appendingPathComponent("libgame-speed.dylib")
    guard (try? folder.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == false,
          let bytes = regularFile(file), !bytes.isEmpty,
          SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == record.sha256
    else { return nil }
    return file.path
}
