import Foundation

@main
enum NvmBinaryLocatorTests {
    static var fm: FileManager { .default }

    static func main() throws {
        let nvm = fm.temporaryDirectory
            .appendingPathComponent("coucou-nvm-\(ProcessInfo.processInfo.processIdentifier)").path
        try? fm.removeItem(atPath: nvm)
        defer { try? fm.removeItem(atPath: nvm) }

        func install(_ version: String, brain: Bool) throws {
            let bin = "\(nvm)/versions/node/\(version)/bin"
            try fm.createDirectory(atPath: bin, withIntermediateDirectories: true)
            fm.createFile(atPath: "\(bin)/node", contents: Data(), attributes: [.posixPermissions: 0o755])
            if brain {
                fm.createFile(atPath: "\(bin)/brain", contents: Data(), attributes: [.posixPermissions: 0o755])
            }
        }
        func alias(_ name: String, _ value: String) throws {
            let file = "\(nvm)/alias/\(name)"
            try fm.createDirectory(atPath: (file as NSString).deletingLastPathComponent,
                                   withIntermediateDirectories: true)
            try value.write(toFile: file, atomically: true, encoding: .utf8)
        }
        func found() -> String? {
            NvmBinaryLocator.find("brain", nvmDir: nvm).map { ($0 as NSString).pathComponents.suffix(3).first! }
        }

        // 1. No nvm at all.
        precondition(NvmBinaryLocator.find("brain", nvmDir: nvm) == nil, "no nvm: nothing found")

        try install("v20.11.1", brain: true)
        try install("v22.9.0", brain: true)
        try install("v22.23.4", brain: true)
        try install("v24.1.0", brain: false)

        // 2. No default alias: the newest Node that has brain (24 doesn't).
        precondition(found() == "v22.23.4", "no alias: newest with brain, got \(found() ?? "nil")")

        // 3. A partial major alias, as `nvm alias default 22` writes it.
        try alias("default", "22\n")
        precondition(found() == "v22.23.4", "alias 22: newest 22.x, got \(found() ?? "nil")")

        // 4. An exact version, with or without v.
        try alias("default", "v22.9.0")
        precondition(found() == "v22.9.0", "alias v22.9.0, got \(found() ?? "nil")")
        try alias("default", "20.11.1")
        precondition(found() == "v20.11.1", "alias 20.11.1, got \(found() ?? "nil")")

        // 5. lts/* → lts/jod → v22.9.0, as nvm writes them.
        try alias("lts/jod", "v22.9.0")
        try alias("lts/*", "lts/jod")
        try alias("default", "lts/*")
        precondition(found() == "v22.9.0", "alias lts/*, got \(found() ?? "nil")")

        // 6. The default Node has no brain: fall back to the newest that has it.
        try alias("default", "24")
        precondition(found() == "v22.23.4", "default without brain: fallback, got \(found() ?? "nil")")

        // 7. node / stable: newest installed.
        try alias("default", "node")
        precondition(found() == "v22.23.4", "alias node: newest with brain, got \(found() ?? "nil")")

        // 8. An alias loop doesn't hang.
        try alias("default", "loop-a")
        try alias("loop-a", "loop-b")
        try alias("loop-b", "loop-a")
        precondition(found() == "v22.23.4", "alias loop: fallback, got \(found() ?? "nil")")

        // 9. Version order is numeric, not alphabetical.
        let sorted = ["v9.0.0", "v22.9.0", "v22.10.0"].compactMap(NodeVersion.init(dirName:)).sorted()
        precondition(sorted.map(\.dirName) == ["v9.0.0", "v22.9.0", "v22.10.0"], "numeric order")
        precondition(NodeVersion(dirName: "system") == nil, "not a version folder")

        // 10. fnm: one folder per Node, the default one behind aliases/default (a symlink).
        let home = fm.temporaryDirectory
            .appendingPathComponent("coucou-fnm-\(ProcessInfo.processInfo.processIdentifier)").path
        try? fm.removeItem(atPath: home)
        defer { try? fm.removeItem(atPath: home) }
        let fnm = "\(home)/.local/share/fnm"
        func fnmInstall(_ version: String, brain: Bool, in dir: String = fnm) throws {
            let bin = "\(dir)/node-versions/\(version)/installation/bin"
            try fm.createDirectory(atPath: bin, withIntermediateDirectories: true)
            fm.createFile(atPath: "\(bin)/node", contents: Data(), attributes: [.posixPermissions: 0o755])
            if brain {
                fm.createFile(atPath: "\(bin)/brain", contents: Data(), attributes: [.posixPermissions: 0o755])
            }
        }
        func fnmDefault(_ version: String) throws {
            try fm.createDirectory(atPath: "\(fnm)/aliases", withIntermediateDirectories: true)
            try? fm.removeItem(atPath: "\(fnm)/aliases/default")
            try fm.createSymbolicLink(atPath: "\(fnm)/aliases/default",
                                      withDestinationPath: "\(fnm)/node-versions/\(version)/installation")
        }
        func fnmFound() -> String? {
            FnmBinaryLocator.find("brain", home: home).map { $0.replacingOccurrences(of: home, with: "~") }
        }

        precondition(fnmFound() == nil, "no fnm: nothing found")
        try fnmInstall("v20.11.1", brain: true)
        try fnmInstall("v22.9.0", brain: true)
        try fnmInstall("v24.1.0", brain: false)
        precondition(fnmFound() == "~/.local/share/fnm/node-versions/v22.9.0/installation/bin/brain",
                     "no default: newest with brain, got \(fnmFound() ?? "nil")")
        try fnmDefault("v20.11.1")
        precondition(fnmFound() == "~/.local/share/fnm/aliases/default/bin/brain",
                     "default alias wins, got \(fnmFound() ?? "nil")")
        try fnmDefault("v24.1.0")
        precondition(fnmFound() == "~/.local/share/fnm/node-versions/v22.9.0/installation/bin/brain",
                     "default without brain: fallback, got \(fnmFound() ?? "nil")")

        // 11. fnm on macOS keeps its folder in Application Support.
        try fm.removeItem(atPath: fnm)
        try fnmInstall("v22.9.0", brain: true, in: "\(home)/Library/Application Support/fnm")
        precondition(fnmFound() == "~/Library/Application Support/fnm/node-versions/v22.9.0/installation/bin/brain",
                     "Application Support, got \(fnmFound() ?? "nil")")

        print("NvmBinaryLocator: all tests passed")
    }
}
