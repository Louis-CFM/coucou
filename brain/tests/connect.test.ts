import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { apply, listTargets, plan, SERVER, type Env } from "../src/connect.js";
import { cmdShimTarget } from "../src/claude-cli.js";

function env(platform: NodeJS.Platform = "linux"): Env {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "brain-connect-test-"));
  // A PATH with no claude: Claude Code's own list (`claude mcp`) is not touched by these tests.
  return { home, platform, env: { PATH: "/nonexistent", HOME: home, APPDATA: path.join(home, "AppData", "Roaming") },
           node: "/usr/bin/node", cli: "/opt/brain/dist/cli.js" };
}

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

describe("brain connect", () => {
  it("lists every AI, and which ones are installed", () => {
    const e = env();
    fs.mkdirSync(path.join(e.home, ".cursor"));
    const t = listTargets(e);
    expect(t.map(x => x.id)).toEqual(expect.arrayContaining(["claude-code", "codex", "cursor", "gemini", "antigravity", "qwen", "chatgpt", "deepseek"]));
    expect(t.find(x => x.id === "cursor")).toMatchObject({ installed: true, connected: false });
    expect(t.find(x => x.id === "codex")).toMatchObject({ installed: false });
    expect(t.find(x => x.id === "chatgpt")).toMatchObject({ kind: "export" });
  });

  it("adds the server to Cursor, keeping what's there, with a dated backup", () => {
    const e = env();
    const file = path.join(e.home, ".cursor", "mcp.json");
    write(file, JSON.stringify({ mcpServers: { github: { command: "gh-mcp" } }, other: 1 }, null, 2));
    const p = plan("cursor", true, e);
    expect(p.same).toBe(false);
    expect(JSON.parse(p.after)).toEqual({ mcpServers: { github: { command: "gh-mcp" }, [SERVER]: { command: "/usr/bin/node", args: ["/opt/brain/dist/cli.js", "mcp"] } }, other: 1 });
    // a dry run writes nothing
    expect(JSON.parse(fs.readFileSync(file, "utf8")).mcpServers[SERVER]).toBeUndefined();
    const r = apply("cursor", true, e, new Date(2026, 11, 10, 14, 5, 9));
    expect(r.backup).toBe(`${file}.coucou-backup-20261210-140509`);
    expect(fs.existsSync(r.backup!)).toBe(true);
    expect(listTargets(e).find(x => x.id === "cursor")!.connected).toBe(true);
    // off: only our entry goes
    apply("cursor", false, e);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ mcpServers: { github: { command: "gh-mcp" } }, other: 1 });
  });

  it("creates a missing file, and says when nothing changes", () => {
    const e = env();
    fs.mkdirSync(path.join(e.home, ".gemini"));
    const r = apply("gemini", true, e);
    expect(r.backup).toBeNull();
    expect(JSON.parse(fs.readFileSync(path.join(e.home, ".gemini", "settings.json"), "utf8")).mcpServers[SERVER]).toBeDefined();
    expect(plan("gemini", true, e).same).toBe(true);
  });

  it("writes Codex's TOML block, with Windows paths kept as they are", () => {
    const e = { ...env("win32"), node: "C:\\Program Files\\nodejs\\node.exe", cli: "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\coucou-brain\\dist\\cli.js" };
    const file = path.join(e.home, ".codex", "config.toml");
    write(file, 'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "x"\n');
    apply("codex", true, e);
    const text = fs.readFileSync(file, "utf8");
    expect(text).toContain('model = "gpt-5"');
    expect(text).toContain("[mcp_servers.other]");
    expect(text).toContain(`[mcp_servers.${SERVER}]\ncommand = 'C:/Program Files/nodejs/node.exe'\nargs = ['C:/Users/me/AppData/Roaming/npm/node_modules/coucou-brain/dist/cli.js', 'mcp']`);
    // twice: still one block
    apply("codex", true, e);
    expect(fs.readFileSync(file, "utf8").split(`[mcp_servers.${SERVER}]`).length).toBe(2);
    apply("codex", false, e);
    expect(fs.readFileSync(file, "utf8")).toBe('model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "x"\n');
  });

  it("uses each tool's own shape (OpenCode, VS Code)", () => {
    const e = env();
    apply("opencode", true, e);
    expect(JSON.parse(fs.readFileSync(path.join(e.home, ".config", "opencode", "opencode.json"), "utf8")).mcp[SERVER])
      .toEqual({ type: "local", command: ["/usr/bin/node", "/opt/brain/dist/cli.js", "mcp"], enabled: true });
    apply("vscode", true, e);
    expect(JSON.parse(fs.readFileSync(path.join(e.home, ".config", "Code", "User", "mcp.json"), "utf8")).servers[SERVER].type).toBe("stdio");
  });

  it("puts the hooks in Claude Code's settings.json, and takes only them out", () => {
    const e = env();
    const file = path.join(e.home, ".claude", "settings.json");
    write(file, JSON.stringify({ model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } }));
    const after = JSON.parse(plan("claude-code", true, e).after);
    expect(after.model).toBe("opus");
    expect(after.hooks.Stop).toHaveLength(1);
    expect(after.hooks.SessionStart[0].hooks[0].command).toContain("brain-session-start.js");
    expect(after.hooks.UserPromptSubmit[0].hooks[0].command).toContain("brain-prompt.js");
    fs.writeFileSync(file, JSON.stringify(after));
    const removed = JSON.parse(plan("claude-code", false, e).after);
    expect(removed).toEqual({ model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } });
  });

  it("leaves a file with comments alone, and has no MCP for ChatGPT", () => {
    const e = env();
    write(path.join(e.home, ".cursor", "mcp.json"), '{\n  // mine\n  "mcpServers": {}\n}');
    expect(() => plan("cursor", true, e)).toThrow(/comments/);
    expect(listTargets(e).find(x => x.id === "cursor")!.note).toBe("comments");
    expect(() => plan("chatgpt", true, e)).toThrow(/export/);
  });
});

describe("npm's claude.cmd on Windows", () => {
  it("finds the script the shim runs", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-shim-test-"));
    const script = path.join(dir, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
    write(script, "");
    const shim = path.join(dir, "claude.cmd");
    write(shim, '@ECHO off\r\nSETLOCAL\r\n"%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
    expect(cmdShimTarget(shim)).toBe(script);
    write(shim, "@echo off\r\nclaude.exe %*\r\n");
    expect(cmdShimTarget(shim)).toBeNull();
  });

  it("finds Claude Code 2.1's native claude.exe, from the shim or the package's bin", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-shim-test-"));
    const pkg = path.join(dir, "node_modules", "@anthropic-ai", "claude-code");
    const exe = path.join(pkg, "bin", "claude.exe");
    write(exe, "");
    const shim = path.join(dir, "claude.cmd");
    write(shim, '@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n');
    expect(cmdShimTarget(shim)).toBe(exe);
    // a shim that names nothing readable: the package says where its program is
    write(shim, "@echo off\r\ncall something %*\r\n");
    write(path.join(pkg, "package.json"), JSON.stringify({ bin: { claude: "bin/claude.exe" } }));
    expect(cmdShimTarget(shim)).toBe(exe);
  });
});
