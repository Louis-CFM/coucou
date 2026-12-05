// Runs package.json build scripts without leaking pnpm-specific `npm_config_*` env vars to npm
// and without clobbering case-insensitive Windows `Path` / `PATH` lookups.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const binDir = resolve(root, "node_modules", ".bin");
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const env = { ...process.env };

// On Windows, `{ ...process.env }` often contains mixed-case `Path` instead of `PATH`.
// Setting `env.PATH` directly creates a duplicate key that shadows `env.Path` in CreateProcess
// and wipes system tools like `cargo`. Merge all `/^path$/i` keys into a single `PATH`.
const pathKeys = Object.keys(env).filter((k) => /^path$/i.test(k));
const existingDirs = pathKeys.flatMap((k) => (env[k] || "").split(delimiter).filter(Boolean));
for (const k of pathKeys) delete env[k];

const prependDirs = [binDir];
if (process.platform === "win32") {
  const home = env.USERPROFILE || env.HOME || "";
  const cargoBin = env.CARGO_HOME
    ? resolve(env.CARGO_HOME, "bin")
    : home
      ? resolve(home, ".cargo", "bin")
      : "";
  if (
    cargoBin &&
    existsSync(cargoBin) &&
    !existingDirs.some((d) => d.toLowerCase() === cargoBin.toLowerCase())
  ) {
    prependDirs.push(cargoBin);
  }
}
env.PATH = [...prependDirs, ...existingDirs].join(delimiter);

for (const key of Object.keys(env)) {
  if (
    /^npm_config_(npm_globalconfig|verify_deps_before_run|_jsr_registry)$/i.test(key)
  ) {
    delete env[key];
  }
}

for (const name of process.argv.slice(2)) {
  const cmd = pkg.scripts?.[name];
  if (!cmd) {
    console.error(`Unknown script in package.json: ${name}`);
    process.exit(1);
  }
  execFileSync(cmd, { cwd: root, env, stdio: "inherit", shell: true });
}
