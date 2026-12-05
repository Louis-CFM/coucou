import Foundation

/// Finds a command that `npm install -g` put in an fnm-managed Node. Like nvm (NvmBinaryLocator),
/// fnm is set up in the shell's rc file, which a Mac app never loads, so asking a shell is not enough.
enum FnmBinaryLocator {
    /// fnm's folder: Application Support on macOS, the XDG data folder when set up that way.
    static func dirs(home: String) -> [String] {
        ["\(home)/Library/Application Support/fnm", "\(home)/.local/share/fnm"]
    }

    /// The executable `name` of the default Node, else of the newest installed Node that has it.
    static func find(_ name: String, home: String) -> String? {
        let fm = FileManager.default
        for dir in dirs(home: home) {
            // `aliases/default` is a symlink to the default Node's `installation` folder.
            let viaDefault = "\(dir)/aliases/default/bin/\(name)"
            if fm.isExecutableFile(atPath: viaDefault) { return viaDefault }
            let versions = "\(dir)/node-versions"
            let installed = ((try? fm.contentsOfDirectory(atPath: versions)) ?? [])
                .compactMap(NodeVersion.init(dirName:))
                .sorted(by: >)
            if let bin = installed.map({ "\(versions)/\($0.dirName)/installation/bin/\(name)" })
                .first(where: { fm.isExecutableFile(atPath: $0) }) {
                return bin
            }
        }
        return nil
    }
}
