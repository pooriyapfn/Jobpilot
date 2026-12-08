import Foundation

/// How to start the engine: which node, which script, which data home.
struct EngineLaunch: Sendable {
    var node: URL
    var arguments: [String]
    var workingDirectory: URL
    var environment: [String: String]
}

enum EngineLocatorError: LocalizedError {
    case repoNotFound
    case nodeNotFound

    var errorDescription: String? {
        switch self {
        case .repoNotFound:
            "Can't find the jobpilot repo (packages/engine/src/bin.ts). Set JOBPILOT_REPO to its path."
        case .nodeNotFound:
            "Can't find Node 22+. Install it, or set JOBPILOT_NODE to the node binary."
        }
    }
}

/// Dev layout: node from your shell + the engine sources in the repo checkout.
/// A packaged .app prefers the node + engine bundled inside it.
enum EngineLocator {
    static let defaultHome = FileManager.default.homeDirectoryForCurrentUser
        .appending(path: "Library/Application Support/JobPilot")

    static func resolve(environment env: [String: String] = ProcessInfo.processInfo.environment,
                        token: String) throws -> EngineLaunch {
        let home = env["JOBPILOT_HOME"].map { URL(fileURLWithPath: $0) } ?? defaultHome
        // A packaged JobPilot.app carries its own node and engine; use them unless the developer overrides.
        let bundled = bundledRuntime(env: env)
        let repo = try bundled?.engine ?? findRepo(env: env)
        let node = try bundled?.node ?? findNode(env: env)

        var childEnv = env
        childEnv["JOBPILOT_HOME"] = home.path
        childEnv["JOBPILOT_TOKEN"] = token
        return EngineLaunch(
            node: node,
            arguments: [
                "--experimental-strip-types",
                "--disable-warning=ExperimentalWarning",
                "--env-file-if-exists=\(home.appending(path: ".env.local").path)",
                "packages/engine/src/bin.ts", "serve", "--exit-on-stdin-close",
            ],
            workingDirectory: repo,
            environment: childEnv
        )
    }

    /// `Contents/Resources/{node,engine}` inside a built .app (see scripts/build-standalone.sh).
    /// JOBPILOT_REPO / JOBPILOT_NODE still win, so development against a checkout keeps working.
    private static func bundledRuntime(env: [String: String], bundle: Bundle = .main) -> (node: URL, engine: URL)? {
        guard env["JOBPILOT_REPO"] == nil, env["JOBPILOT_NODE"] == nil, let resources = bundle.resourceURL else { return nil }
        let node = resources.appending(path: "node")
        let engine = resources.appending(path: "engine")
        let fm = FileManager.default
        guard fm.isExecutableFile(atPath: node.path), fm.fileExists(atPath: engine.appending(path: "packages/engine/src/bin.ts").path) else { return nil }
        return (node, engine)
    }

    private static func findRepo(env: [String: String], file: String = #filePath) throws -> URL {
        let marker = "packages/engine/src/bin.ts"
        let fm = FileManager.default
        var candidates: [URL] = []
        if let p = env["JOBPILOT_REPO"] { candidates.append(URL(fileURLWithPath: p)) }
        // Walk up from the current directory, then from this source file (works when launched from Xcode).
        for start in [URL(fileURLWithPath: fm.currentDirectoryPath), URL(fileURLWithPath: file)] {
            var dir = start
            for _ in 0..<8 {
                candidates.append(dir)
                dir = dir.deletingLastPathComponent()
            }
        }
        if let hit = candidates.first(where: { fm.fileExists(atPath: $0.appending(path: marker).path) }) { return hit }
        throw EngineLocatorError.repoNotFound
    }

    private static func findNode(env: [String: String]) throws -> URL {
        let fm = FileManager.default
        if let p = env["JOBPILOT_NODE"], fm.isExecutableFile(atPath: p) { return URL(fileURLWithPath: p) }
        // GUI apps get a minimal PATH, so ask a login shell (picks up nvm / Homebrew).
        let shell = Process()
        shell.executableURL = URL(fileURLWithPath: "/bin/zsh")
        shell.arguments = ["-lc", "command -v node"]
        let out = Pipe()
        shell.standardOutput = out
        shell.standardError = FileHandle.nullDevice
        try? shell.run()
        shell.waitUntilExit()
        let path = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            .split(whereSeparator: \.isNewline).last.map(String.init) ?? ""
        if fm.isExecutableFile(atPath: path) { return URL(fileURLWithPath: path) }
        for fallback in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] where fm.isExecutableFile(atPath: fallback) {
            return URL(fileURLWithPath: fallback)
        }
        throw EngineLocatorError.nodeNotFound
    }
}
