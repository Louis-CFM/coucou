import Foundation

/// Finds a command that `npm install -g` put in an nvm-managed Node, the way nvm itself would.
///
/// A Mac app gets a bare PATH and never loads `~/.zshrc`, where nvm usually sets itself up, so
/// asking a shell is not enough. nvm's default alias is often partial (`22`, `lts/*`, `node`)
/// while Node lives in `versions/node/v22.23.4`: resolve the alias to the newest matching version.
enum NvmBinaryLocator {
    /// The executable `name` of the default Node, else of the newest installed Node that has it.
    static func find(_ name: String, nvmDir: String) -> String? {
        let fm = FileManager.default
        let versionsDir = (nvmDir as NSString).appendingPathComponent("versions/node")
        let installed = ((try? fm.contentsOfDirectory(atPath: versionsDir)) ?? [])
            .compactMap(NodeVersion.init(dirName:))
            .sorted(by: >)
        func bin(_ v: NodeVersion) -> String { "\(versionsDir)/\(v.dirName)/bin/\(name)" }

        if let alias = resolveAlias("default", nvmDir: nvmDir),
           let v = newest(matching: alias, in: installed),
           fm.isExecutableFile(atPath: bin(v)) {
            return bin(v)
        }
        return installed.map(bin).first { fm.isExecutableFile(atPath: $0) }
    }

    /// Follows nvm's alias files (`default` → `lts/*` → `lts/jod` → `v22.23.4`) to the final value.
    static func resolveAlias(_ name: String, nvmDir: String) -> String? {
        let aliasDir = (nvmDir as NSString).appendingPathComponent("alias")
        var value = name
        var seen: Set<String> = []
        while seen.insert(value).inserted {
            let file = (aliasDir as NSString).appendingPathComponent(value)
            guard let next = try? String(contentsOfFile: file, encoding: .utf8)
                .trimmingCharacters(in: .whitespacesAndNewlines), !next.isEmpty else {
                return value == name ? nil : value
            }
            value = next
        }
        return value
    }

    /// The newest installed version an alias value points to: `22`, `v22.23`, `v22.23.4`, `node`, `stable`.
    static func newest(matching alias: String, in installed: [NodeVersion]) -> NodeVersion? {
        if alias == "node" || alias == "stable" { return installed.max() }
        let wanted = alias.hasPrefix("v") ? String(alias.dropFirst()) : alias
        let parts = wanted.split(separator: ".").map { Int($0) }
        guard !parts.isEmpty, !parts.contains(nil) else { return nil }
        let prefix = parts.compactMap { $0 }
        return installed.filter { $0.parts.starts(with: prefix) }.max()
    }
}

/// A Node folder of nvm, `v22.23.4`.
struct NodeVersion: Comparable {
    let dirName: String
    let parts: [Int]

    init?(dirName: String) {
        guard dirName.hasPrefix("v") else { return nil }
        let parts = dirName.dropFirst().split(separator: ".").map { Int($0) }
        guard parts.count == 3, !parts.contains(nil) else { return nil }
        self.dirName = dirName
        self.parts = parts.compactMap { $0 }
    }

    static func < (a: NodeVersion, b: NodeVersion) -> Bool { a.parts.lexicographicallyPrecedes(b.parts) }
}
