#!/usr/bin/env node
/**
 * brain CLI — entry point
 *
 * brain ingest [--since YYYY-MM-DD] [--project <name>] [--limit <n>] [--dry-run] [--include-subagents]
 *             [--session <id...>] [--repo <name...>] [--repos-only] [--sessions-only]
 * brain stats
 */
import { claudeCommand } from "./claude-cli.js";
import { Command } from "commander";
import crypto from "node:crypto";
import fs from "node:fs";
import { spawnSync as _spawnSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { loadConfig } from "./config.js";
import { expandHome, toSlug } from "./utils.js";
import {
  discoverSessions,
  discoverRepos,
  readSession,
  collectRepo,
  collectClaudeExport,
  formatConversationAsSessionCondensed,
} from "./collect.js";
import { Manifest } from "./manifest.js";
import {
  backgroundPlan, dailyLimitOf, digestedToday, takeLock, dropLock, writeProgress, clearProgress, readProgress,
  countDigest, FailureBreaker,
} from "./background.js";
import { digestSessionWithRetry, digestRepo, digestPromptHash, ClaudeLimitError } from "./digest.js";
import {
  ensureBrainDir,
  writeRecord,
  recordFilePath,
  updateProjectFromSession,
  updateProjectFromRepo,
  updateLessons,
  updateLouis,
  updatePeople,
  validateAllLinks,
  collectAllIds,
  rebuildIndex,
  rebuildAllPages,
  gitCommit,
  normalizeFilePaths,
  getOpenElements,
} from "./write.js";
import { computeStats } from "./stats.js";
import { runCoverage, formatCoverageResult } from "./coverage.js";
import { rebuildFts, writeHooksConfig, appendCorrection } from "./fts.js";
import { maskSecrets } from "./mask.js";
import type { StoredElement } from "./elements.js";
import {
  FIXED_DOMAINS,
  getKnownProjectSlugs,
  remapDesktopProjects,
} from "./desktop-routing.js";

const pkg = JSON.parse(
  fs.readFileSync(new URL("../package.json", import.meta.url), "utf-8"),
);

const program = new Command();

program
  .name("brain")
  .description("Coucou Brain — digest Claude Code sessions and repos into a Markdown knowledge base")
  .version(pkg.version);

// ── safety guard ──────────────────────────────────────────────────────────────

function assertNoRemote(brainPath: string): void {
  const expanded = expandHome(brainPath);
  const result = _spawnSync("git", ["-C", expanded, "remote"], { encoding: "utf8" });
  if (result.stdout?.trim()) {
    console.error(
      "❌  CoucouBrain a un remote git configuré (" +
        result.stdout.trim().split("\n").join(", ") +
        ").\n" +
        "   Ce repo contient de la mémoire de travail en clair — retire le remote avant de continuer :\n" +
        "   git -C " + expanded + " remote remove <nom>"
    );
    process.exit(1);
  }
}


// ── ingest ────────────────────────────────────────────────────────────────────

program
  .command("ingest")
  .description("Digest sessions and repos into ~/CoucouBrain/")
  .option("--since <date>", "Only sessions after this date (YYYY-MM-DD)")
  .option("--project <name>", "Only process sessions matching this project name")
  .option("--session <id...>", "Only process these session UUIDs (space-separated or repeated)")
  .option("--repo <name...>", "Only process repos whose path contains this name")
  .option("--limit <n>", "Max number of sessions to process", parseInt)
  .option("--dry-run", "Show what would be processed without calling the model")
  .option("--include-subagents", "Also process subagent sessions")
  .option("--repos-only", "Only process repos, skip sessions")
  .option("--sessions-only", "Only process sessions, skip repos")
  .option("--force", "Re-digest sessions even if already processed with the same prompt version")
  .option("--claude-export <path>", "Ingest a Claude.ai data export (zip or folder with conversations.json)")
  .option("--background", "How an app starts it on a timer: nothing at the default depth, at most dailyLimit sessions a day, sessions only")
  .action(async (opts) => {
    const config = loadConfig();
    assertNoRemote(config.brainPath);

    // A run an app starts on a timer spends the user's Claude limit: it keeps to the depth and the daily limit.
    const background = opts.background ? backgroundPlan(config) : null;
    if (background && !background.run) {
      console.log(background.reason === "depth"
        ? "Depth is \"search\": nothing is read by a model. Choose Live or Full in the memory settings to digest sessions."
        : `Daily limit reached (${dailyLimitOf(config)} sessions today). It continues tomorrow.`);
      return;
    }
    if (!opts.dryRun) {
      if (!takeLock(config)) {
        console.log("Another ingest is already running: nothing to do.");
        return;
      }
      process.on("exit", () => { dropLock(config); clearProgress(config); });
    }
    const manifest = new Manifest(config.brainPath);
    const currentPromptHash = digestPromptHash();

    if (!opts.dryRun) {
      ensureBrainDir(config);
      // Clean what brain's own sessions brought into the memory, once (idempotent).
      const { forgetInternalSessions } = await import("./internal.js");
      const gone = forgetInternalSessions(config);
      if (gone.records || gone.memories) {
        rebuildAllPages(config);
        console.log(`\n  🧹 Travail de brain lui-même retiré de la mémoire : ${gone.records} fiche(s), ${gone.memories} souvenir(s)`);
      }
    }

    // Collect repo paths for file normalization
    const allRepoPaths = [
      ...config.repoPaths.map((p: string) => expandHome(p)),
      ...(config.additionalRepoPaths ?? []).map((p: string) => expandHome(p)),
    ];

    // ── Sessions ──────────────────────────────────────────────────────────────
    if (!opts.reposOnly && !opts.claudeExport) {
      const allDiscovered = discoverSessions(config, {
        includeSubagents: opts.includeSubagents,
        sinceDate: opts.since ?? background?.since,
        projectFilter: opts.project,
      });

      const activeSessions = allDiscovered.filter((s) => s.isActive);
      const discovered = allDiscovered.filter((s) => !s.isActive);

      if (activeSessions.length > 0) {
        console.log(
          `\n  ⏭  ${activeSessions.length} session(s) active(s) ignorée(s) (modifiée(s) il y a < ${config.activeSessionMinutes ?? 30} min) :`
        );
        for (const s of activeSessions) {
          console.log(`     ${s.id.slice(0, 8)}…  ${s.projectPath.slice(-40)}`);
        }
      }

      for (const s of discovered) {
        manifest.upsertSession({
          id: s.id,
          project_path: s.projectPath,
          jsonl_path: s.jsonlPath,
          hash: s.hash,
        });
      }

      const discoveredIds = new Set(discovered.map((d) => d.id));
      // Date lookup for chronological sort (oldest→newest so latest session wins etatActuel)
      const discoveredDateById = new Map(discovered.map((d) => [d.id, d.date]));
      let pending = manifest
        .getPendingSessions()
        .filter((s) => discoveredIds.has(s.id))
        .sort((a, b) => {
          const da = discoveredDateById.get(a.id) ?? "0";
          const db = discoveredDateById.get(b.id) ?? "0";
          return da.localeCompare(db);
        });

      // --session filter
      if (opts.session?.length) {
        const ids: string[] = opts.session;
        pending = pending.filter((s) =>
          ids.some((id) => s.id === id || s.id.startsWith(id))
        );
        for (const id of ids) {
          const done = manifest.getAllSessions().find(
            (s) => (s.id === id || s.id.startsWith(id)) && s.status === "done"
          );
          if (done && !pending.find((p) => p.id === done.id)) {
            // Skip if prompt unchanged and not --force
            if (!opts.force && manifest.isUpToDate(done.id, currentPromptHash)) {
              console.log(`  ⏭  ${done.id.slice(0, 8)}… déjà digéré avec le même prompt (--force pour forcer)`);
              continue;
            }
            manifest.resetSessionToPending(done.id);
            pending.push({ ...done, status: "pending" });
          }
        }
      }

      const limit = background ? background.max : opts.limit;
      const toProcess = limit ? pending.slice(0, limit) : pending;

      console.log("\n📚 Sessions");
      console.log(`  Découvertes : ${discovered.length}`);
      console.log(`  À traiter   : ${pending.length}`);
      if (limit) console.log(`  Limitées à  : ${toProcess.length}`);

      if (opts.dryRun) {
        console.log("\n--- DRY RUN : sessions ---");
        let totalTokens = 0;
        for (const s of toProcess) {
          const disc = discovered.find((d) => d.id === s.id)!;
          try {
            const condensed = readSession(s.jsonl_path);
            totalTokens += condensed.estimatedTokens;
            const maskedCount = condensed.masked.reduce((n, m) => n + m.count, 0);
            const rawKb = (disc.sizeBytes / 1024).toFixed(0);
            const tokens = condensed.estimatedTokens.toLocaleString();
            console.log(
              `  ${disc.date}  ${s.project_path.slice(-45).padEnd(47)}` +
                `  ~${tokens} tokens  ${rawKb}KB raw` +
                (maskedCount > 0 ? `  🔒 ${maskedCount} masqués` : "")
            );
          } catch (e) {
            console.log(
              `  ${s.id.slice(0, 8)}  [erreur: ${(e as Error).message.slice(0, 60)}]`
            );
          }
        }
        console.log(`\n  Total estimé : ~${totalTokens.toLocaleString()} tokens condensés`);
      } else {
        const maskedByType: Record<string, number> = {};
        let doneCount = 0;
        let failCount = 0;
        const breaker = new FailureBreaker();

        for (const s of toProcess) {
          const idx = doneCount + failCount + 1;
          writeProgress(config, idx - 1, toProcess.length);
          console.log(
            `\n  [${idx}/${toProcess.length}] ${s.project_path.slice(-50)} / ${s.id.slice(0, 8)}…`
          );

          // Track record file path so we can delete it on failure
          let recordFileCreated: string | null = null;

          try {
            const condensed = readSession(s.jsonl_path);
            console.log(`    ~${condensed.estimatedTokens.toLocaleString()} tokens condensés`);

            // Skip near-empty sessions — not enough content for meaningful digest
            if (condensed.estimatedTokens < 30) {
              console.log(`    ⏭  session quasi vide, ignorée`);
              manifest.markSessionIgnored(s.id);
              continue;
            }

            for (const m of condensed.masked) {
              maskedByType[m.type] = (maskedByType[m.type] ?? 0) + m.count;
            }

            const openElements = getOpenElements(config);
            if (openElements.length > 0) {
              console.log(`    ${openElements.length} éléments ouverts transmis au modèle`);
            }

            const digest = await digestSessionWithRetry(condensed, config, openElements);
            // Fallback: if LLM returned no projects, use the session's project path hint
            if (digest.projects.length === 0) {
              digest.projects = [condensed.projectNameHint];
            }
            const primaryProject = digest.projects[0]!;

            // Build current valid IDs (before writing this record)
            const allIds = collectAllIds(config);

            const recordId = writeRecord(condensed, digest, config, allRepoPaths);
            recordFileCreated = recordFilePath(
              config,
              condensed.id,
              condensed.date,
              primaryProject
            );

            // Pre-register all IDs this session will produce
            allIds.add(recordId);
            for (const proj of digest.projects) {
              allIds.add(`proj_${toSlug(proj)}`);
            }
            for (const name of (digest.people ?? [])) {
              allIds.add(`people_${toSlug(name)}`);
            }
            allIds.add("lessons");
            allIds.add("louis");

            // Merge into project pages
            for (const proj of digest.projects) {
              const slug = toSlug(proj);
              console.log(`    → merge dans projects/${slug}.md`);
              updateProjectFromSession(slug, digest, condensed.date, recordId, config, allIds);
            }

            // Update global pages
            updateLessons(digest, condensed.date, recordId, config, allIds);
            updateLouis(digest, condensed.date, recordId, config, allIds);
            updatePeople(digest, condensed.date, recordId, config, allIds);

            manifest.markSessionDone(s.id, recordId, digest.projects, currentPromptHash);
            countDigest(config);
            breaker.ok();
            doneCount++;
            console.log(`    ✓ ${recordId}`);
          } catch (e) {
            if (e instanceof ClaudeLimitError) {
              // Not the session's fault: leave it to the next run and stop asking Claude now.
              console.error(`    ⏸  Claude refuse pour l'instant : ${e.message.slice(0, 200)}`);
              break;
            }
            console.error(`    ✗ Échec: ${(e as Error).message.slice(0, 200)}`);
            manifest.markSessionFailed(s.id);
            failCount++;
            const stop = breaker.failed();

            // Clean up: delete record file if it was created before the failure
            if (recordFileCreated && fs.existsSync(recordFileCreated)) {
              fs.unlinkSync(recordFileCreated);
              console.log(`    🗑  fiche supprimée (échec propre)`);
            }
            if (stop) {
              console.error("    ⏸  Trois échecs de suite : arrêt, pour ne pas dépenser la limite de Claude pour rien.");
              break;
            }
          }
        }

        console.log(`\n  Sessions : ${doneCount} OK, ${failCount} échec(s)`);
        if (Object.keys(maskedByType).length > 0) {
          console.log("  Secrets masqués :", JSON.stringify(maskedByType));
        }
      }
    }

    // ── Repos ─────────────────────────────────────────────────────────────────
    if (!opts.sessionsOnly && !opts.claudeExport && !background) {
      const repos = discoverRepos(config);
      console.log(`\n🗂  Repos : ${repos.length} découverts`);

      for (const repoPath of repos) {
        manifest.upsertRepo({ path: repoPath, last_commit: "unknown" });
      }

      const repoSet = new Set(repos);
      let pendingRepos = manifest.getPendingRepos().filter((r) => repoSet.has(r.path));

      if (opts.repo?.length) {
        const names: string[] = opts.repo;
        pendingRepos = pendingRepos.filter((r) =>
          names.some((name) => r.path.toLowerCase().includes(name.toLowerCase()))
        );
      }

      if (opts.dryRun) {
        console.log("\n--- DRY RUN : repos ---");
        for (const r of pendingRepos) console.log(`  ${r.path}`);
      } else {
        let repoDone = 0;
        for (const r of pendingRepos) {
          console.log(`\n  Repo: ${r.path}`);
          try {
            const condensed = collectRepo(r.path, config.repoAliases);
            if (!condensed) {
              console.log("    pas un repo git, skip");
              continue;
            }
            if (condensed.isDataless) {
              console.log("    ☁️  déchargé par iCloud (dataless) — ignoré");
              manifest.markRepoFailed(r.path);
              continue;
            }
            const repoDigest = await digestRepo(condensed, config);
            const allIds = collectAllIds(config);
            allIds.add(`proj_${toSlug(repoDigest.slug)}`);
            const pageId = updateProjectFromRepo(condensed, repoDigest, config, allIds);
            manifest.markRepoDone(r.path, pageId);
            repoDone++;
            console.log(`    ✓ ${pageId}`);
          } catch (e) {
            console.error(`    ✗ ${(e as Error).message.slice(0, 200)}`);
            manifest.markRepoFailed(r.path);
          }
        }
        console.log(`\n  Repos : ${repoDone} OK`);
      }
    }

    // ── Claude Desktop export (--claude-export) ───────────────────────────────
    if (opts.claudeExport) {
      // Fail fast if the path doesn't exist
      const exportResolved = expandHome(opts.claudeExport);
      if (!fs.existsSync(exportResolved)) {
        console.error(`\n✗  Export introuvable : ${exportResolved}`);
        manifest.close();
        process.exit(1);
      }

      console.log("\n💬 Conversations Claude Desktop");
      let conversations: ReturnType<typeof collectClaudeExport> = [];
      try {
        conversations = collectClaudeExport(opts.claudeExport);
      } catch (e) {
        console.error(`  ✗ Lecture export échouée : ${(e as Error).message}`);
        manifest.close();
        process.exit(1);
      }

      console.log(`  Découvertes : ${conversations.length}`);

      for (const conv of conversations) {
        manifest.upsertDesktopConversation({
          uuid: conv.uuid,
          updated_at: conv.updated_at ?? conv.created_at ?? "",
        });
      }

      // Sort newest→oldest so recent conversations are processed first; apply --limit
      const pendingDesktop = manifest.getPendingDesktopConversations()
        .filter((e) => conversations.some((c) => c.uuid === e.uuid))
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

      const toProcessDesktop = opts.limit ? pendingDesktop.slice(0, opts.limit) : pendingDesktop;

      console.log(`  En attente   : ${pendingDesktop.length}`);
      console.log(`  À traiter    : ${toProcessDesktop.length}${opts.limit ? ` (limité à ${opts.limit})` : ""}`);

      if (opts.dryRun) {
        console.log("\n--- DRY RUN : conversations ---");
        for (const e of toProcessDesktop) {
          const conv = conversations.find((c) => c.uuid === e.uuid)!;
          console.log(`  ${e.updated_at.slice(0, 10)}  ${(conv.name ?? e.uuid).slice(0, 70)}`);
        }
      } else {
        let desktopDone = 0;
        let desktopFail = 0;

        // Compute valid projects list once (known slugs + fixed domains)
        const desktopConfig = config;
        const knownSlugs = getKnownProjectSlugs(config.brainPath);
        const validProjects = [...knownSlugs, ...FIXED_DOMAINS];

        for (const entry of toProcessDesktop) {
          const conv = conversations.find((c) => c.uuid === entry.uuid)!;
          const idx = desktopDone + desktopFail + 1;
          console.log(
            `\n  [${idx}/${toProcessDesktop.length}] ${(conv.name ?? entry.uuid).slice(0, 70)}`
          );

          let recordFileCreated: string | null = null;

          try {
            const condensed = formatConversationAsSessionCondensed(conv);
            console.log(`    ~${condensed.estimatedTokens.toLocaleString()} tokens condensés`);

            if (condensed.estimatedTokens < 30) {
              console.log(`    ⏭  conversation quasi vide, ignorée`);
              manifest.markDesktopConversationFailed(entry.uuid);
              continue;
            }

            let digest: import("./digest.js").SessionDigest;

            if (condensed.estimatedTokens < 300) {
              // Minimal record: no LLM call, default domain "perso", 0 elements
              console.log(`    ⚡ minimal (${condensed.estimatedTokens} tokens) → perso`);
              digest = {
                title: (conv.name ?? conv.uuid).slice(0, 60),
                summary: condensed.messages
                  .slice(0, 3)
                  .map((m) => `${m.role === "human" ? "Q" : "R"}: ${m.text.slice(0, 200)}`)
                  .join("\n"),
                projects: ["perso"],
                elements: [],
                taches_faites: [],
                taches_abandonnees: [],
                remplacees: [],
                project_states: [],
                files_touched: [],
                people: [],
              };
            } else {
              // Full LLM digest — LLM picks projects from validProjects list
              // 10-min timeout per chunk to handle large conversations (multi-chunk via chunking)
              const openElements = getOpenElements(desktopConfig);
              digest = await digestSessionWithRetry(condensed, desktopConfig, openElements, {
                timeoutMs: 900_000,
                validProjects,
              });
              if (digest.projects.length === 0) {
                digest.projects = ["perso"];
              }

              // Post-validate: enforce LLM stayed within knownSlugs ∪ FIXED_DOMAINS;
              // extract people slugs; fall back to "perso" if nothing valid survived
              const { projects: remapped, extraPeople } = remapDesktopProjects(
                digest.projects,
                knownSlugs,
                conv.name ?? "",
                condensed.messages
              );
              digest.projects = remapped;
              if (extraPeople.length > 0) {
                digest.people = [...(digest.people ?? []), ...extraPeople];
              }
            }

            const primaryProject = digest.projects[0]!;

            const allIds = collectAllIds(config);
            const recordId = writeRecord(condensed, digest, config, allRepoPaths);
            recordFileCreated = recordFilePath(
              config,
              condensed.id,
              condensed.date,
              primaryProject
            );

            allIds.add(recordId);
            for (const proj of digest.projects) {
              allIds.add(`proj_${toSlug(proj)}`);
            }
            for (const name of (digest.people ?? [])) {
              allIds.add(`people_${toSlug(name)}`);
            }
            allIds.add("lessons");
            allIds.add("louis");

            for (const proj of digest.projects) {
              const slug = toSlug(proj);
              console.log(`    → ${slug}`);
              updateProjectFromSession(slug, digest, condensed.date, recordId, config, allIds, {
                sourceType: "desktop",
              });
            }

            updateLessons(digest, condensed.date, recordId, config, allIds);
            updateLouis(digest, condensed.date, recordId, config, allIds);
            updatePeople(digest, condensed.date, recordId, config, allIds);

            manifest.markDesktopConversationDone(
              entry.uuid,
              recordId,
              digest.projects,
              currentPromptHash
            );
            desktopDone++;
            console.log(`    ✓ ${recordId}`);
          } catch (e) {
            if (e instanceof ClaudeLimitError) {
              console.error(`    ⏸  Claude refuse pour l'instant : ${e.message.slice(0, 200)}`);
              break;
            }
            console.error(`    ✗ Échec: ${(e as Error).message.slice(0, 200)}`);
            manifest.markDesktopConversationFailed(entry.uuid);
            desktopFail++;

            if (recordFileCreated && fs.existsSync(recordFileCreated)) {
              fs.unlinkSync(recordFileCreated);
              console.log(`    🗑  fiche supprimée (échec propre)`);
            }
          }
        }

        console.log(`\n  Conversations : ${desktopDone} OK, ${desktopFail} échec(s)`);
      }
    }

    if (!opts.dryRun) {
      // Final link validation pass
      const allIds = collectAllIds(config);
      allIds.add("lessons");
      allIds.add("louis");
      allIds.add("index");

      const fixed = validateAllLinks(config, allIds);
      if (fixed.length > 0) {
        console.log(`\n  🔗 Liens corrigés dans : ${fixed.join(", ")}`);
      }

      rebuildIndex(config);
      const doneCount = manifest.getAllSessions().filter((s) => s.status === "done").length;
      gitCommit(config, `brain: ingestion — ${doneCount} fiches`);

      // Rebuild FTS index and write hooks config
      try {
        process.stdout.write("\n  🔍 Reconstruction de l'index FTS…");
        const { elements, corrections } = rebuildFts(config);
        console.log(` ${elements} éléments + ${corrections} corrections`);
        writeHooksConfig(config);
        console.log("  ✓ Hooks config écrite dans ~/.claude/brain-hooks.json");
      } catch (e) {
        console.warn(`  ⚠️  FTS rebuild failed (non bloquant) : ${(e as Error).message}`);
      }

      // Save graph.json for instant Coucou reads
      try {
        const { buildGraph, saveGraphJson } = await import("./graph.js");
        saveGraphJson(config, buildGraph(config));
        console.log("  ✓ graph.json sauvegardé");
      } catch (e) {
        console.warn(`  ⚠️  graph.json save failed : ${(e as Error).message}`);
      }
    }

    manifest.close();
  });

// ── rebuild ───────────────────────────────────────────────────────────────────

program
  .command("rebuild")
  .description("Re-render all pages from state files (no LLM calls)")
  .action(() => {
    const config = loadConfig();
    const rebuilt = rebuildAllPages(config);
    console.log(`Rebuilt ${rebuilt.length} pages:`);
    rebuilt.forEach((p) => console.log(`  ${p}`));

    try {
      process.stdout.write("🔍 Reconstruction de l'index FTS… ");
      const { elements, corrections } = rebuildFts(config);
      console.log(`${elements} éléments + ${corrections} corrections`);
      writeHooksConfig(config);
      console.log("✓ Hooks config écrite dans ~/.claude/brain-hooks.json");
    } catch (e) {
      console.warn(`⚠️  FTS rebuild failed : ${(e as Error).message}`);
    }
  });

// ── stats ─────────────────────────────────────────────────────────────────────

program
  .command("stats")
  .description("Compute stats from ~/CoucouBrain/ and output JSON")
  .option("--pretty", "Pretty-print JSON")
  .action((opts) => {
    const config = loadConfig();
    const stats = computeStats(config);
    console.log(opts.pretty ? JSON.stringify(stats, null, 2) : JSON.stringify(stats));
  });

// ── coverage ──────────────────────────────────────────────────────────────────

program
  .command("coverage")
  .description("Compare brain pages to golden set and report missing elements")
  .option("--golden <path>", "Path to golden set JSON file")
  .action((opts) => {
    const config = loadConfig();
    // Priority: --golden flag > local state file (private, gitignored) > example file
    const localGoldenPath = path.join(expandHome(config.brainPath), ".state", "golden-set.json");
    const exampleGoldenPath = path.join(
      path.dirname(new URL(import.meta.url).pathname),
      "..",
      "tests",
      "golden-set.example.json"
    );
    const goldenPath = opts.golden
      ? path.resolve(opts.golden)
      : fs.existsSync(localGoldenPath)
        ? localGoldenPath
        : exampleGoldenPath;

    try {
      const result = runCoverage(config, goldenPath);
      console.log(formatCoverageResult(result));
      if (result.missing.length > 0) {
        process.exitCode = 1;
      }
    } catch (e) {
      console.error(`Coverage error: ${(e as Error).message}`);
      process.exitCode = 1;
    }
  });

// ── correct ───────────────────────────────────────────────────────────────────

program
  .command("correct <texte>")
  .description("Append a correction to ~/CoucouBrain/corrections.md under a named scope section")
  .option("--scope <scope>", "Section cible : 'global' ou slug de projet (ex: reels, sbe-hub)", "global")
  .action((texte: string, opts: { scope: string }) => {
    const config = loadConfig();
    try {
      appendCorrection(config, texte, opts.scope);
      console.log(`✓ Correction ajoutée sous §${opts.scope} dans corrections.md`);
    } catch (e) {
      console.error(`Erreur : ${(e as Error).message}`);
      process.exitCode = 1;
    }
  });

// ── ignore ────────────────────────────────────────────────────────────────────

program
  .command("ignore <session-id>")
  .description("Mark a session as ignored — it will never be digested")
  .option("--raison <text>", "Reason for ignoring (stored in manifest)")
  .action((sessionId: string, opts: { raison?: string }) => {
    const config = loadConfig();
    const manifest = new Manifest(config.brainPath);
    const existing = manifest.getSession(sessionId);
    if (!existing) {
      // Session not yet collected — upsert it as ignored
      // Find the JSONL file by scanning Claude projects dirs
      const { claudeProjectsPath } = config;
      const claudeBase = expandHome(claudeProjectsPath);
      let jsonlPath: string | null = null;
      let projectPath: string | null = null;
      try {
        for (const proj of fs.readdirSync(claudeBase)) {
          const candidate = path.join(claudeBase, proj, `${sessionId}.jsonl`);
          if (fs.existsSync(candidate)) {
            jsonlPath = candidate;
            projectPath = proj;
            break;
          }
        }
      } catch {}
      if (!jsonlPath || !projectPath) {
        console.error(`Session ${sessionId} introuvable dans ${claudeBase}`);
        process.exitCode = 1;
        manifest.close();
        return;
      }
      const hash = crypto.createHash("sha256")
        .update(fs.readFileSync(jsonlPath))
        .digest("hex")
        .slice(0, 16);
      manifest.upsertSession({ id: sessionId, project_path: projectPath, jsonl_path: jsonlPath, hash });
    }
    manifest.markSessionIgnored(sessionId, opts.raison);
    const reason = opts.raison ? ` (${opts.raison})` : "";
    console.log(`✓ Session ${sessionId} marquée 'ignored'${reason}`);
    manifest.close();
  });

// ── enrich ────────────────────────────────────────────────────────────────────

program
  .command("enrich")
  .description("Add keywords to existing elements that don't have them, then rebuild FTS")
  .option("--dry-run", "Show counts but don't write")
  .option("--project <slug>", "Restrict to one project")
  .option("--batch <n>", "Elements per LLM call (default 15)", "15")
  .action(async (opts: { dryRun?: boolean; project?: string; batch: string }) => {
    const config = loadConfig();
    assertNoRemote(config.brainPath);
    const { spawnSync } = await import("node:child_process");
    const stateDir = path.join(expandHome(config.brainPath), ".state", "proj");
    if (!fs.existsSync(stateDir)) {
      console.error("No state dir found. Run brain ingest first.");
      process.exitCode = 1;
      return;
    }

    if (!opts.dryRun) {
      const { gitCommit } = await import("./write.js");
      gitCommit(config, "brain: snapshot pré-enrich");
    }

    const batchSize = Math.max(1, Math.min(50, parseInt(opts.batch, 10) || 15));
    let totalMissing = 0;
    let totalWritten = 0;

    for (const f of fs.readdirSync(stateDir)) {
      if (!f.endsWith(".json")) continue;
      const stateFile = path.join(stateDir, f);
      let state: { id: string; elements: Array<{ id: string; kind: string; texte: string; keywords?: string[] }> };
      try {
        state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      } catch { continue; }

      if (opts.project && !state.id.includes(opts.project)) continue;

      const missing = state.elements.filter(
        (e) => !e.keywords || e.keywords.length === 0
      );
      if (missing.length === 0) continue;

      totalMissing += missing.length;
      console.log(`${state.id}: ${missing.length} elements sans keywords`);
      if (opts.dryRun) continue;

      // Process in batches
      let changed = false;
      for (let i = 0; i < missing.length; i += batchSize) {
        const batch = missing.slice(i, i + batchSize);
        const maskedBatch = batch.map((e) => ({
          id: e.id,
          kind: e.kind,
          texte: maskSecrets(e.texte).text,
        }));
        // the marker keeps this run out of the index (it is brain talking to Claude, not you)
        const prompt = `<!-- coucou-brain-internal -->
Génère 6 à 10 keywords de recherche FR+EN pour chaque élément.
Inclure les racines des mots composés (ex "Redesign" → "design"), synonymes, domaine, verbes d'action.

Éléments :
${JSON.stringify(maskedBatch, null, 2)}

Réponds UNIQUEMENT avec le JSON :
[{"id": "...", "keywords": ["k1", "k2", "k3", "k4", "k5", "k6"]}]`;

        const result = spawnSync(
          process.execPath,
          ["-e", `
const { spawnSync } = require('child_process');
const r = spawnSync('claude', [
  '--print', '--model', 'claude-haiku-4-5-20251001',
  '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
  '--tools', '', '--disallowed-tools', 'LSP',
], {
  input: process.argv[1], encoding: 'utf8', timeout: 60000,
  env: { ...process.env, COUCOU_BRAIN_INTERNAL: '1' }
});
process.stdout.write(r.stdout || '');
process.stderr.write(r.stderr || '');
process.exitCode = r.status || 0;
`, prompt],
          { encoding: "utf8", timeout: 90000 }
        );

        const raw = (result.stdout ?? "").trim();
        if (!raw) {
          console.error(`  Batch ${i}-${i + batch.length}: no output`);
          continue;
        }

        let parsed: Array<{ id: string; keywords: string[] }>;
        try {
          // Strip markdown code fences if present
          const json = raw.replace(/^```[a-z]*\n?/, "").replace(/\n?```$/, "");
          parsed = JSON.parse(json);
        } catch {
          console.error(`  Batch ${i}-${i + batch.length}: invalid JSON`);
          continue;
        }

        for (const item of parsed) {
          const elem = state.elements.find((e) => e.id === item.id);
          if (elem && Array.isArray(item.keywords) && item.keywords.length > 0) {
            elem.keywords = item.keywords.map((k: unknown) => String(k)).slice(0, 10);
            changed = true;
            totalWritten++;
          }
        }
        process.stdout.write(`  ${Math.min(i + batchSize, missing.length)}/${missing.length} enrichis\r`);
      }
      process.stdout.write("\n");

      if (changed) {
        fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), "utf8");
      }
    }

    console.log(`\nTotal : ${totalMissing} sans keywords, ${totalWritten} enrichis`);

    if (!opts.dryRun && totalWritten > 0) {
      console.log("Rebuilding FTS...");
      const { rebuildFts: rebuild, writeHooksConfig: writeHooks } = await import("./fts.js");
      const result = rebuild(config);
      writeHooks(config);
      console.log(`FTS rebuilt: ${result.elements} elements`);
    }
  });

// ── dedup ─────────────────────────────────────────────────────────────────────

program
  .command("dedup")
  .description("Merge near-duplicate elements across all project state files, then rebuild FTS")
  .option("--dry-run", "Show counts but don't write")
  .option("--threshold <n>", "Jaccard similarity threshold (default: 0.7)", "0.7")
  .action(async (opts) => {
    const config = loadConfig();
    assertNoRemote(config.brainPath);
    const { dedupElements } = await import("./elements.js");
    type DedupJournalEntry = import("./elements.js").DedupJournalEntry;
    const brainBase = expandHome(config.brainPath);
    const stateDir = path.join(brainBase, ".state", "proj");

    if (!fs.existsSync(stateDir)) {
      console.error("State dir not found:", stateDir);
      process.exitCode = 1;
      return;
    }

    const threshold = parseFloat(opts.threshold);
    const allJournal: Array<DedupJournalEntry & { stateFile: string }> = [];
    let totalMerged = 0;

    if (!opts.dryRun) {
      // Git snapshot before any writes — allows `git checkout` restore
      const { gitCommit } = await import("./write.js");
      gitCommit(config, "brain: snapshot pré-dedup");
    }

    for (const f of fs.readdirSync(stateDir)) {
      if (!f.endsWith(".json")) continue;
      const stateFile = path.join(stateDir, f);
      let state: { id: string; elements: StoredElement[] };
      try {
        state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      } catch { continue; }

      const before = state.elements.length;
      const { elements, merged, journal } = dedupElements(state.elements, threshold);
      if (merged === 0) continue;

      console.log(`${state.id}: ${before} → ${elements.length} (${merged} merged)`);
      for (const entry of journal) {
        allJournal.push({ ...entry, stateFile: f });
      }
      totalMerged += merged;

      if (!opts.dryRun) {
        state.elements = elements;
        fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), "utf8");
      }
    }

    if (totalMerged === 0) {
      console.log("No duplicates found.");
      return;
    }

    console.log(`\nTotal merged: ${totalMerged}`);

    if (!opts.dryRun) {
      // Append to journal
      const journalPath = path.join(brainBase, ".state", "dedup-journal.json");
      const existing: typeof allJournal = fs.existsSync(journalPath)
        ? JSON.parse(fs.readFileSync(journalPath, "utf8"))
        : [];
      fs.writeFileSync(journalPath, JSON.stringify([...existing, ...allJournal], null, 2), "utf8");
      console.log(`Journal: ${journalPath} (${allJournal.length} entries)`);

      console.log("Rebuilding FTS...");
      const { rebuildFts: rebuild, writeHooksConfig: writeHooks } = await import("./fts.js");
      const result = rebuild(config);
      writeHooks(config);
      console.log(`FTS rebuilt: ${result.elements} elements`);
    } else {
      // Show up to 10 sample merges in dry-run
      console.log("\nSample merges (dry-run):");
      allJournal.slice(0, 10).forEach((e, i) => {
        console.log(`  ${i + 1}. ${e.from} → ${e.into} (sim=${e.similarity.toFixed(2)}) [${e.stateFile}]`);
      });
    }
  });

// ── reset ─────────────────────────────────────────────────────────────────────

program
  .command("reset")
  .description("Reset all done/failed sessions and repos to pending for full re-ingestion. Keeps 'ignored' sessions.")
  .option("--confirm", "Required to actually run the reset")
  .action((opts) => {
    if (!opts.confirm) {
      console.log("Ajoute --confirm pour effectuer le reset.");
      console.log("Les sessions 'ignored' (fiches de test, digestions internes) sont conservées.");
      return;
    }
    const config = loadConfig();
    assertNoRemote(config.brainPath);
    const manifest = new Manifest(config.brainPath);
    const { sessions, repos } = manifest.resetForReingestion();
    manifest.close();
    console.log(`Reset : ${sessions} session(s), ${repos} repo(s) remis en pending.`);
  });

// ── mcp ───────────────────────────────────────────────────────────────────────

program
  .command("mcp")
  .description("Start the CoucouBrain MCP server (stdio transport)")
  .action(async () => {
    const { startMcpServer } = await import("./mcp/server.js");
    await startMcpServer();
  });

// ── pause / resume ────────────────────────────────────────────────────────────

program
  .command("pause")
  .description("Suspend hook injections (useful for Twitch live / recording sessions)")
  .action(() => {
    const config = loadConfig();
    const flagPath = path.join(expandHome(config.brainPath), ".state", "paused");
    fs.mkdirSync(path.dirname(flagPath), { recursive: true });
    fs.writeFileSync(flagPath, new Date().toISOString(), "utf8");
    console.log("⏸  Brain hooks en pause. Les sessions Claude Code ne recevront plus de contexte brain.");
    console.log("   Relancer avec : brain resume");
  });

program
  .command("resume")
  .description("Re-enable hook injections after a pause")
  .action(() => {
    const config = loadConfig();
    const flagPath = path.join(expandHome(config.brainPath), ".state", "paused");
    if (fs.existsSync(flagPath)) {
      fs.unlinkSync(flagPath);
      console.log("▶️  Brain hooks réactivés.");
    } else {
      console.log("(Pas en pause — rien à faire.)");
    }
  });

// ── index (Level 1 — raw FTS, no LLM) ────────────────────────────────────────

program
  .command("index")
  .description("Index conversations and sessions as raw text (no LLM). Enables `brain search`.")
  .option("--claude-export <path>", "Path to Claude.ai export zip or folder (overrides config)")
  .action(async (opts: { claudeExport?: string }) => {
    const config = loadConfig();
    assertNoRemote(config.brainPath);
    const { rebuildRawIndex } = await import("./rawindex.js");

    console.log("\n📑 Indexation brut (niveau 1 — sans LLM)\n");
    const result = rebuildRawIndex(config, {
      claudeExportPath: opts.claudeExport,
      onProgress: (msg) => console.log(msg),
    });

    const secs = (result.durationMs / 1000).toFixed(1);
    console.log(`\n✓ Index raw construit en ${secs}s`);
    console.log(`  Conversations claude.ai : ${result.conversations}`);
    console.log(`  Sessions Claude Code    : ${result.sessions}`);
    console.log(`  Messages indexés        : ${result.messages.toLocaleString()}`);

    // Save graph.json for instant Coucou reads
    try {
      const { buildGraph, saveGraphJson } = await import("./graph.js");
      saveGraphJson(config, buildGraph(config));
      console.log(`  ✓ graph.json sauvegardé`);
    } catch (e) {
      console.warn(`  ⚠️  graph.json save failed : ${(e as Error).message}`);
    }

    console.log(`\n  Utilisez "brain search <texte>" pour chercher.`);
  });

// ── search (Level 1 — raw FTS) ────────────────────────────────────────────────

program
  .command("search <query>")
  .description("Search indexed conversations and sessions (raw text, no LLM)")
  .option("--limit <n>", "Max results per page (default 10)", parseInt)
  .option("--offset <n>", "Skip first N conversations", parseInt)
  .option("--source <src>", "Filter by source: claude (claude.ai), code (Claude Code sessions), codex, gemini, qwen, chatgpt, deepseek")
  .option("--json", "Output raw JSON for programmatic use (Coucou app)")
  .action(async (query: string, opts: { limit?: number; offset?: number; source?: string; json?: boolean }) => {
    const config = loadConfig();
    const { searchRaw, getRawStats, rawDbPath } = await import("./rawindex.js");

    const dbPath = rawDbPath(config);
    if (!fs.existsSync(expandHome(dbPath))) {
      if (opts.json) {
        console.log(JSON.stringify({ error: "index_missing", total: 0, results: [] }));
      } else {
        console.error('Index raw introuvable. Lance "brain index" d\'abord.');
        process.exitCode = 1;
      }
      return;
    }

    if (query.trim().length < 3) {
      if (opts.json) {
        console.log(JSON.stringify({ error: "query_too_short", total: 0, results: [] }));
      } else {
        console.error("Requête trop courte (minimum 3 caractères).");
        process.exitCode = 1;
      }
      return;
    }

    // Map --source flag to internal source filter
    // claude and code are the Mac's names; the other AIs keep theirs (codex, gemini, chatgpt…)
    const sourceFilter = opts.source === "claude" ? "desktop" : opts.source === "code" ? "session" : opts.source || undefined;

    const limit = opts.limit ?? 10;
    const offset = opts.offset ?? 0;
    const { results, total } = searchRaw(config, query, limit, offset, sourceFilter);

    if (opts.json) {
      console.log(JSON.stringify({
        total,
        results: results.map((r) => ({
          id: r.convId,
          titre: r.convTitle,
          source: r.source === "desktop" ? "claude" : r.source === "session" ? "code" : r.source,
          date: r.convDate,
          extrait: r.excerpt,
          lien: r.convLink,
          projet: r.project,
          nbMentions: r.nbMentions,
        })),
      }));
      return;
    }

    if (total === 0) {
      console.log(`Aucun résultat pour "${query}".`);
      const stats = getRawStats(config);
      if (stats) {
        console.log(`  (index: ${stats.messages.toLocaleString()} messages, ${stats.conversations} conversations, ${stats.sessions} sessions)`);
      }
      return;
    }

    const showing = offset + results.length;
    const more = total > showing ? `  (--offset ${showing} pour la suite)` : "";
    console.log(`\n🔍 "${query}" — ${total} conversation(s)  [${offset + 1}-${showing}]${more}\n`);

    for (let i = 0; i < results.length; i++) {
      const r = results[i]!;
      const num = `[${offset + i + 1}]`;
      const source = r.source === "desktop" ? `claude.ai` : `session:${r.project}`;
      const link = r.convLink ? `\n     ${r.convLink}` : "";
      const role = r.role === "human" ? "Human" : "Claude";
      const excerpt = r.excerpt.length > 180 ? r.excerpt.slice(0, 177) + "…" : r.excerpt;

      console.log(`${num} "${r.convTitle}"  ${r.convDate}  (${source})`);
      console.log(`     ${role}: ${excerpt}`);
      if (link) console.log(link);
      console.log();
    }
  });

// ── page ──────────────────────────────────────────────────────────────────────

program
  .command("page <id>")
  .description("Everything memory knows about one node of the graph (Memory › Graph page)")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, opts: { json?: boolean }) => {
    const config = loadConfig();
    const { nodePage } = await import("./node-page.js");
    try {
      const page = nodePage(config, id);
      if (opts.json) { console.log(JSON.stringify(page ?? { error: "not_found", id })); return; }
      if (!page) { console.error(`✗ introuvable : ${id}`); process.exitCode = 1; return; }
      console.log(`\n  ${page.title}  (${page.kind}${page.date ? ", " + page.date : ""})`);
      if (page.summary) console.log(`\n  ${page.summary}`);
      for (const s of page.sections) { console.log(`\n  ${s.title}`); for (const it of s.items) console.log(`   - ${it}`); }
      console.log();
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message, id })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

// ── suggest ───────────────────────────────────────────────────────────────────

program
  .command("suggest")
  .description("Recent conversations and searches worth trying (Memory › Search before typing)")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { json?: boolean }) => {
    const config = loadConfig();
    const { suggestions } = await import("./suggest.js");
    try {
      const s = suggestions(config);
      if (opts.json) { console.log(JSON.stringify(s)); return; }
      console.log(`\n  À chercher : ${s.searches.join(" · ") || "—"}\n`);
      for (const c of s.recent) console.log(`  ${c.date}  ${c.titre}${c.projet ? `  (${c.projet})` : ""}`);
      console.log();
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message, recent: [], searches: [] })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

// ── show (Level 1 — raw FTS) ──────────────────────────────────────────────────

program
  .command("show <id>")
  .description("Show full conversation by ID, with digested elements if available")
  .option("--json", "Output raw JSON for programmatic use (Coucou app)")
  .action(async (id: string, opts: { json?: boolean }) => {
    const config = loadConfig();
    const { getConversationMessages, rawDbPath } = await import("./rawindex.js");

    const dbPath = rawDbPath(config);
    if (!fs.existsSync(expandHome(dbPath))) {
      if (opts.json) {
        console.log(JSON.stringify({ error: "index_missing" }));
      } else {
        console.error('Index raw introuvable. Lance "brain index" d\'abord.');
        process.exitCode = 1;
      }
      return;
    }

    const conv = getConversationMessages(config, id);
    if (!conv) {
      if (opts.json) {
        console.log(JSON.stringify({ error: "not_found", id }));
      } else {
        console.error(`Conversation introuvable : ${id}`);
        process.exitCode = 1;
      }
      return;
    }

    // Look up digested elements from LLM state files (Level 2+)
    type ElemOut = { kind: string; texte: string; statut: string | null };
    let elements: ElemOut[] | null = null;
    let projets: string[] = [];

    try {
      // Check manifest for record_id
      const { Manifest } = await import("./manifest.js");
      const manifest = new Manifest(config.brainPath);
      const session = manifest.getSession(id);
      const desktopEntry = !session ? manifest.getDesktopConversation(id) : null;
      const recordId = session?.record_id ?? desktopEntry?.record_id ?? null;
      projets = JSON.parse(session?.projects ?? desktopEntry?.projects ?? "[]");
      manifest.close();

      if (recordId) {
        // Scan state files for elements belonging to this record
        const stateDir = path.join(expandHome(config.brainPath), ".state", "proj");
        if (fs.existsSync(stateDir)) {
          elements = [];
          for (const file of fs.readdirSync(stateDir)) {
            if (!file.endsWith(".json")) continue;
            try {
              const raw = fs.readFileSync(path.join(stateDir, file), "utf8");
              const state: { elements: Array<{ id: string; kind: string; texte: string; statut?: string | null; sources: string[] }> } = JSON.parse(raw);
              for (const elem of state.elements) {
                if (elem.sources.includes(recordId)) {
                  elements.push({ kind: elem.kind, texte: elem.texte, statut: elem.statut ?? null });
                }
              }
            } catch {}
          }
        }
      }
    } catch {}

    if (opts.json) {
      console.log(JSON.stringify({
        id: conv.id,
        titre: conv.titre,
        source: conv.source === "desktop" ? "claude" : conv.source === "session" ? "code" : conv.source,
        date: conv.date,
        lien: conv.lien,
        projet: conv.projet,
        projets,
        messages: conv.messages,
        elements,
      }));
      return;
    }

    // Human-readable output
    console.log(`\n📄 "${conv.titre}"  ${conv.date}  (${conv.source})`);
    if (conv.lien) console.log(`   ${conv.lien}`);
    console.log(`   Projet: ${conv.projet || "(inconnu)"}`);
    console.log(`\n${conv.messages.length} messages:\n`);
    for (const msg of conv.messages.slice(0, 5)) {
      const role = msg.role === "human" ? "Human" : "Claude";
      console.log(`  [${role}] ${msg.text.slice(0, 200)}`);
    }
    if (conv.messages.length > 5) console.log(`  … (+${conv.messages.length - 5} messages)`);

    if (elements === null) {
      console.log("\n  (pas encore digérée par le LLM)");
    } else if (elements.length > 0) {
      console.log(`\n${elements.length} éléments retenus:`);
      for (const e of elements) {
        console.log(`  [${e.kind}${e.statut ? " " + e.statut : ""}] ${e.texte.slice(0, 100)}`);
      }
    }
    console.log();
  });

// ── graph (Level 1+) ──────────────────────────────────────────────────────────

program
  .command("graph")
  .description("Build a knowledge graph (nodes + edges) from indexed conversations and LLM state")
  .option("--json", "Output raw JSON for programmatic use (Coucou app)")
  .option("--limit <n>", "Max nodes (default 5000)", parseInt)
  .action(async (opts: { json?: boolean; limit?: number }) => {
    const config = loadConfig();
    const { buildGraph, saveGraphJson } = await import("./graph.js");

    // Fast path: graph.json already computed by brain index / brain ingest
    if (opts.json && !opts.limit) {
      const { expandHome } = await import("./utils.js");
      const graphJsonPath = path.join(expandHome(config.brainPath), ".state", "graph.json");
      if (fs.existsSync(graphJsonPath)) {
        process.stdout.write(fs.readFileSync(graphJsonPath, "utf8"));
        return;
      }
    }

    const data = buildGraph(config, { limit: opts.limit ?? 5000 });
    // Save for next time (so subsequent calls go through the fast path)
    if (!opts.limit) saveGraphJson(config, data);

    if (opts.json) {
      console.log(JSON.stringify(data));
      return;
    }

    console.log(`\n🕸  Graphe : ${data.nodes.length} nœuds, ${data.edges.length} liens`);
    const byKind: Record<string, number> = {};
    for (const n of data.nodes) byKind[n.kind] = (byKind[n.kind] ?? 0) + 1;
    for (const [kind, count] of Object.entries(byKind)) {
      console.log(`   ${kind}: ${count}`);
    }
    console.log(`\n  Utilisez --json pour l'export complet.`);
  });

// ── recurrences ───────────────────────────────────────────────────────────────

program
  .command("recurrences")
  .description("Detect recurring topics, repeated errors, and artifact counts")
  .option("--json", "Output raw JSON for programmatic use (Coucou app)")
  .action(async (opts: { json?: boolean }) => {
    const config = loadConfig();
    const { computeRecurrences } = await import("./recurrences.js");

    const data = computeRecurrences(config);

    if (opts.json) {
      console.log(JSON.stringify(data));
      return;
    }

    if (data.groupes.length > 0) {
      console.log(`\n🔁 Sujets récurrents (${data.groupes.length}):`);
      for (const g of data.groupes.slice(0, 10)) {
        const freq = g.freqJours !== null ? ` · tous les ~${g.freqJours}j` : "";
        console.log(`   "${g.titre}"  ${g.count} fois${freq}`);
      }
    } else {
      console.log("\n  Aucun sujet récurrent (minimum 5 conversations similaires).");
    }

    if (data.erreurs.length > 0) {
      console.log(`\n⚠️  Erreurs répétées (${data.erreurs.length}):`);
      for (const e of data.erreurs.slice(0, 5)) {
        console.log(`   ${e.statut} ×${e.count}  ${e.texte.slice(0, 80)}`);
      }
    }

    if (data.artifacts.length > 0) {
      console.log(`\n📦 Éléments par type:`);
      for (const a of data.artifacts) {
        console.log(`   ${a.kind}: ${a.count}`);
      }
    }
    console.log();
  });

// ── patterns / skill / install-skill ──────────────────────────────────────────

program
  .command("patterns")
  .description("Find the tasks you keep asking Claude to do, that could become skills")
  .option("--json", "Output JSON (Coucou app)")
  .option("--cached", "Only read the last analysis, no LLM call")
  .option("--force", "Analyse every project again")
  .action(async (opts: { json?: boolean; cached?: boolean; force?: boolean }) => {
    const config = loadConfig();
    const { findPatterns, readPatterns } = await import("./patterns.js");
    const { runClaude } = await import("./digest.js");
    let result;
    try {
      result = opts.cached
        ? readPatterns(config)
        : findPatterns(config, (prompt, model) => runClaude(prompt, model), {
            force: opts.force,
            onProgress: (done, total, projet) => {
              if (opts.json) process.stderr.write(`PROGRESS ${done}/${total} ${projet}\n`);
              else console.log(`  [${done + 1}/${total}] ${projet}…`);
            },
          });
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }   // the app shows the message
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1; return;
    }
    if (opts.json) { console.log(JSON.stringify(result)); return; }
    if (result.patterns.length === 0) {
      console.log("\n  Aucune tâche répétée trouvée pour l'instant.");
    } else {
      console.log(`\n🔁 Ce qui pourrait devenir un skill (${result.patterns.length}) :`);
      for (const p of result.patterns) {
        const vu = [p.count ? `${p.count} fois` : "", p.sources?.length ? `fichiers : ${p.sources.join(", ")}` : ""].filter(Boolean).join(" · ");
        console.log(`   ${p.nom}  — ${vu} · ${p.projet}${p.installe ? " · installé" : p.skillPath ? " · brouillon" : ""}`);
        console.log(`     id : ${p.id}`);
      }
    }
    if (result.running) console.log("\n  Une analyse est déjà en cours (l'app ou un autre terminal).");
    else if (result.stale > 0) console.log(`\n  ${result.stale} projet(s) ont changé : « brain patterns » pour les relire.`);
    console.log();
  });

program
  .command("usage")
  .description("Which memories your agents use the most, the most useful ones, the ones that never served")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { json?: boolean }) => {
    const config = loadConfig();
    const { usageReport } = await import("./usage.js");
    const r = usageReport(config);
    if (opts.json) { console.log(JSON.stringify(r)); return; }
    console.log(`\n📊 Mémoire utilisée : ${r.used}/${r.memories} souvenirs ont déjà servi`);
    console.log(`   30 derniers jours : ${r.uses30} utilisations dans ${r.sessions30} sessions (${r.picks30} cherchées par l'agent lui-même)`);
    const list = (title: string, items: typeof r.useful, what: (u: (typeof r.useful)[number]) => string) => {
      if (!items.length) return;
      console.log(`\n${title}`);
      for (const u of items) console.log(`   ${what(u).padEnd(14)} [${u.project}] ${u.text.slice(0, 90)}`);
    };
    list("Les plus utilisés (30 jours)", r.top.month, u => `${u.uses}×`);
    list("Les plus utiles", r.useful, u => `${u.sessions} sessions`);
    list(`Jamais utilisés (${r.unusedCount})`, r.unused.slice(0, 10), u => u.date);
    if (r.archivedCount) console.log(`\n   ${r.archivedCount} souvenir(s) archivé(s) : « brain restore <id> » pour en ramener un.`);
    console.log();
  });

/** After memories leave or come back: pages, search index, hooks and the galaxy follow. */
async function refreshAfterArchive(config: ReturnType<typeof loadConfig>, message: string): Promise<void> {
  rebuildAllPages(config);
  try { rebuildFts(config); writeHooksConfig(config); } catch { /* the next ingest rebuilds it */ }
  try {
    const { buildGraph, saveGraphJson } = await import("./graph.js");
    saveGraphJson(config, buildGraph(config));
  } catch { /* the next index rebuilds it */ }
  gitCommit(config, message);
}

program
  .command("archive <ids...>")
  .description("Take memories out of what the agents read (kept aside: « brain restore » brings them back)")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (ids: string[], opts: { json?: boolean }) => {
    const config = loadConfig();
    const { archiveMemories } = await import("./archive.js");
    const n = archiveMemories(config, ids);
    if (n) await quiet(opts.json, () => refreshAfterArchive(config, `brain: ${n} souvenir(s) archivé(s)`));
    if (opts.json) { console.log(JSON.stringify({ archived: n })); return; }
    console.log(n ? `✓ ${n} souvenir(s) archivé(s). « brain restore <id> » pour en ramener.` : "Aucun de ces ids dans la mémoire.");
  });

program
  .command("restore <ids...>")
  .description("Bring archived memories back")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (ids: string[], opts: { json?: boolean }) => {
    const config = loadConfig();
    const { restoreMemories } = await import("./archive.js");
    const n = restoreMemories(config, ids);
    if (n) await quiet(opts.json, () => refreshAfterArchive(config, `brain: ${n} souvenir(s) restauré(s)`));
    if (opts.json) { console.log(JSON.stringify({ restored: n })); return; }
    console.log(n ? `✓ ${n} souvenir(s) de retour dans la mémoire.` : "Aucun de ces ids dans les archives.");
  });

/** With --json, stdout is for the app's JSON only: the logs of a step go to stderr. */
async function quiet(json: boolean | undefined, fn: () => Promise<void>): Promise<void> {
  if (!json) return fn();
  const log = console.log;
  console.log = (...a: unknown[]) => process.stderr.write(a.join(" ") + "\n");
  try { await fn(); } finally { console.log = log; }
}

// ── mochis ───────────────────────────────────────────────────────────────────

/** Proposals dropped here that came from the Cloud: the Cloud drops them too, best effort. */
async function tellCloudDropped(config: ReturnType<typeof loadConfig>, runIds: string[]): Promise<void> {
  if (!runIds.length) return;
  const { cloudDecide, readCloudConfig } = await import("./cloud-client.js");
  if (!readCloudConfig(config)) return;
  for (const id of runIds) {
    try { await cloudDecide(config, id, false); } catch { /* dropped here already; the Cloud keeps its copy */ }
  }
}

const mochi = program.command("mochi").description("Mochis: small agents that work from your memory");
const cliPath = () => new URL(import.meta.url).pathname;

mochi
  .command("list")
  .description("The Mochis, their schedule and their last run")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { json?: boolean }) => {
    const config = loadConfig();
    const { mochiStatuses, schedulerInstalled } = await import("./mochis.js");
    const list = mochiStatuses(config);
    if (opts.json) { console.log(JSON.stringify({ scheduler: schedulerInstalled(), mochis: list })); return; }
    for (const m of list) {
      const last = m.last ? `${m.last.status} ${m.last.t.slice(0, 16).replace("T", " ")}` : "jamais lancé";
      const fr = (config.language ?? "fr").toLowerCase().startsWith("fr");
      const on: Record<string, string> = fr
        ? { "issue-label": `issues marquées « ${m.label} »`, "ci-failed": "quand la CI échoue", "pr-opened": "à chaque nouvelle PR", "issue-opened": "à chaque nouvelle issue" }
        : { "issue-label": `issues labelled "${m.label}"`, "ci-failed": "when CI fails", "pr-opened": "on new PRs", "issue-opened": "on new issues" };
      const when = m.kind === "watch" ? (fr ? "toutes les 15 minutes" : "every 15 minutes")
        : [m.on && on[m.on], m.schedule !== "manual" || !(m.on && on[m.on]) ? m.schedule : null].filter(Boolean).join(" + ");
      const where = m.repo ? ` · ${m.repo}` : "";
      console.log(`${m.enabled ? "●" : "○"} ${m.name} (${m.id}) · ${when} · ${m.level}${where} · ${last}`);
    }
  });

mochi
  .command("run <id>")
  .description("Run a Mochi now")
  .option("--json", "Output JSON (Coucou app)")
  .option("--scheduled", "Count it as a scheduled run (Coucou shows it in the notch when it ends)")
  .option("--mail <base64>", "For a mail Mochi: the mail, as JSON in base64 {from, subject, date, text, account, mailbox, messageId}")
  .option("--ask <base64>", "What you ask it for this run, in base64 (said to it from Telegram): added to its instructions")
  .action(async (id: string, opts: { json?: boolean; scheduled?: boolean; mail?: string; ask?: string }) => {
    const config = loadConfig();
    const { runMochi, loadMochi } = await import("./mochis.js");
    // a Mochi in the Cloud runs there: the Cloud starts it, its result comes back like the others
    const inCloud = loadMochi(config, id);
    if (inCloud?.cloud && !opts.mail) {
      const fr = (config.language ?? "fr").startsWith("fr");
      try {
        const { cloudRunNow } = await import("./cloud-client.js");
        const { started } = await cloudRunNow(config, id);
        const output = started
          ? (fr ? "Lancé dans le Cloud : son résultat arrive ici quand il a fini." : "Started in the Cloud: its result comes here when it's done.")
          : (fr ? "Rien à faire pour l'instant dans le Cloud (aucune issue avec son label)." : "Nothing to do in the Cloud for now (no issue with its label).");
        const r = { t: new Date().toISOString(), trigger: "manual", status: started ? "ok" : "skipped", ms: 0, output };
        if (opts.json) console.log(JSON.stringify(r)); else console.log(output);
      } catch (e) {
        if (opts.json) console.log(JSON.stringify({ status: "error", error: (e as Error).message }));
        else console.error(`✗ ${(e as Error).message}`);
      }
      return;
    }
    let r;
    try {
      const mail = opts.mail ? JSON.parse(Buffer.from(opts.mail, "base64").toString("utf8")) : undefined;
      const ask = opts.ask ? Buffer.from(opts.ask, "base64").toString("utf8").trim() : "";
      const fr = (config.language ?? "fr").startsWith("fr");
      const context = ask ? { title: fr ? "Ce qu'on te demande pour ce passage" : "What you're asked for this run", text: ask } : undefined;
      r = runMochi(config, id, { trigger: mail ? "mail" : opts.scheduled ? "schedule" : "manual", mail, context });
    }
    catch (e) { if (opts.json) { console.log(JSON.stringify({ status: "error", error: (e as Error).message })); return; } throw e; }
    if (opts.json) { console.log(JSON.stringify(r)); return; }
    if (r.status === "ok") console.log(r.output);
    else console.error(`✗ ${r.status} : ${r.error ?? ""}`);
  });

mochi
  .command("runs <id>")
  .description("The last runs of a Mochi")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, opts: { json?: boolean }) => {
    const config = loadConfig();
    const { readRuns } = await import("./mochis.js");
    const runs = readRuns(config, id).slice(-30).reverse();
    if (opts.json) { console.log(JSON.stringify(runs)); return; }
    for (const r of runs) {
      const cost = r.usage ? `  $${r.usage.costUsd.toFixed(2)}` : "";
      console.log(`${r.t.slice(0, 16).replace("T", " ")}  ${r.status}  ${r.trigger}  ${(r.ms / 1000).toFixed(0)} s${cost}  ${r.error ?? r.file ?? ""}`);
    }
  });

mochi
  .command("stats <id>")
  .description("What a Mochi got done: PRs opened and merged, reviews and replies posted, PRs closed, time saved (estimate)")
  .option("--days <n>", "How many days back", "30")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, opts: { days: string; json?: boolean }) => {
    const config = loadConfig();
    const { mochiStats } = await import("./mochis.js");
    try {
      const s = mochiStats(config, id, Math.max(1, Number(opts.days) || 30));
      if (opts.json) { console.log(JSON.stringify(s)); return; }
      console.log(`PR ${s.prsOpened} (${s.prsMerged} merged) · reviews ${s.reviews} · replies ${s.replies} · closed ${s.closed} · ~${Math.round(s.savedMinutes / 60 * 10) / 10} h saved`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

mochi
  .command("usage")
  .description("What each Mochi cost over the last days: runs, average and total, at API rates")
  .option("--days <n>", "How many days back", "30")
  .option("--json", "Output JSON")
  .action(async (opts: { days: string; json?: boolean }) => {
    const config = loadConfig();
    const { usageSummary } = await import("./mochis.js");
    const list = usageSummary(config, Math.max(1, Number(opts.days) || 30));
    if (opts.json) { console.log(JSON.stringify(list)); return; }
    for (const m of list) {
      const avg = m.avgUsd === null ? "—" : `$${m.avgUsd.toFixed(2)}/run`;
      const tok = m.avgTokens ? ` · ${Math.round(m.avgTokens.turns)} turns, ${Math.round((m.avgTokens.input + m.avgTokens.cacheWrite + m.avgTokens.cacheRead) / 1000)}k in, ${Math.round(m.avgTokens.output / 1000)}k out` : "";
      console.log(`${m.name} (${m.id}, ${m.model}) · ${m.runs} runs, ${m.priced} priced · ${avg} · $${m.totalUsd.toFixed(2)} total${tok}`);
    }
  });

mochi
  .command("enable <id> <state>")
  .description("Turn a Mochi on or off (on|off); wakes or stops the scheduler")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, state: string, opts: { json?: boolean }) => {
    const config = loadConfig();
    const { setEnabled, syncScheduler, enableTeamOf } = await import("./mochis.js");
    const ok = setEnabled(config, id, state === "on");
    // a lead turned on wakes its team
    const woken = ok && state === "on" ? enableTeamOf(config, id) : [];
    // a Cloud Mochi turned on or off here: the Cloud too
    const { loadMochi } = await import("./mochis.js");
    if (ok && [id, ...woken].some(x => loadMochi(config, x)?.cloud)) {
      const { syncCloudMochis } = await import("./cloud-client.js");
      await syncCloudMochis(config).catch(() => { /* shown on the Cloud page */ });
    }
    let scheduler = false, error: string | undefined;
    try { scheduler = syncScheduler(config, cliPath()); } catch (e) { error = (e as Error).message; }
    if (opts.json) { console.log(JSON.stringify({ ok, scheduler, error, woken })); return; }
    console.log(ok ? `✓ ${id} : ${state}${woken.length ? ` (+ ${woken.join(", ")})` : ""}${scheduler ? " · planification active" : ""}` : `Mochi introuvable : ${id}`);
    if (error) console.error(`⚠️  ${error}`);
  });

mochi
  .command("show <id>")
  .description("A Mochi's settings and instructions")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, opts: { json?: boolean }) => {
    const config = loadConfig();
    const { loadMochi } = await import("./mochis.js");
    const m = loadMochi(config, id);
    if (opts.json) { console.log(JSON.stringify(m ?? { error: `Mochi introuvable : ${id}` })); return; }
    if (!m) { console.error(`Mochi introuvable : ${id}`); process.exitCode = 1; return; }
    console.log(fs.readFileSync(m.file, "utf8"));
  });

mochi
  .command("save")
  .description("Create or rewrite a Mochi from JSON (base64): {id?, name, instructions, schedule, color, outfit, budget, access, level}")
  .requiredOption("--data <base64>", "The Mochi, as JSON in base64")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { data: string; json?: boolean }) => {
    const config = loadConfig();
    const { saveMochi, syncScheduler } = await import("./mochis.js");
    const { checkRepo } = await import("./agents.js");
    try {
      const data = JSON.parse(Buffer.from(opts.data, "base64").toString("utf8"));
      // a repo Mochi's repository is checked like in `brain mochi add`
      if (data?.kind === "repo" && typeof data.repo === "string" && data.repo.trim()) {
        const bad = checkRepo(path.resolve(expandHome(data.repo.trim())), (config.language ?? "fr").toLowerCase().startsWith("fr"));
        if (bad) throw new Error(bad);
      }
      const m = saveMochi(config, data);
      // a Cloud Mochi changed here: the Cloud gets it too (its level, its instructions)
      if (m.cloud) {
        const { syncCloudMochis } = await import("./cloud-client.js");
        await syncCloudMochis(config).catch(() => { /* shown on the Cloud page; the Mac's copy is saved */ });
      }
      let scheduler = false;
      try { scheduler = syncScheduler(config, cliPath()); } catch { /* shown by enable */ }
      if (opts.json) { console.log(JSON.stringify({ id: m.id, scheduler })); return; }
      console.log(`✓ ${m.name} (${m.id})`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

mochi
  .command("from-pattern <id>")
  .description("Draft a Mochi from one pattern (see brain patterns); nothing is saved")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, opts: { json?: boolean }) => {
    const config = loadConfig();
    const { mochiFromPattern } = await import("./mochis.js");
    const { runClaude } = await import("./digest.js");
    if (!opts.json) console.log("\n  Claude relit les conversations de cette tâche et écrit le Mochi (1 à 2 minutes)…");
    try {
      const r = mochiFromPattern(config, id, (prompt, model) => runClaude(prompt, model));
      if (opts.json) { console.log(JSON.stringify(r)); return; }
      console.log(`\n${r.name} · ${r.schedule}\n\n${r.instructions}\n`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

mochi
  .command("draft")
  .description("Write a Mochi from what you type (one sentence is enough); nothing is saved")
  .requiredOption("--text <base64>", "What the Mochi should do, in base64")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { text: string; json?: boolean }) => {
    const config = loadConfig();
    const { draftMochi } = await import("./mochis.js");
    const { runClaude } = await import("./digest.js");
    try {
      const r = draftMochi(config, Buffer.from(opts.text, "base64").toString("utf8"), (prompt, model) => runClaude(prompt, model));
      if (opts.json) { console.log(JSON.stringify(r)); return; }
      console.log(`\n${r.name} · ${r.kind} · ${r.on === "schedule" ? r.schedule : r.on}\n\n${r.instructions}\n`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

mochi
  .command("try")
  .description("Run a Mochi once before saving it (JSON in base64, like save): nothing is logged; a code Mochi only reads")
  .requiredOption("--data <base64>", "The Mochi, as JSON in base64")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { data: string; json?: boolean }) => {
    const config = loadConfig();
    const { tryMochi } = await import("./mochis.js");
    const { checkRepo } = await import("./agents.js");
    let r;
    try {
      const data = JSON.parse(Buffer.from(opts.data, "base64").toString("utf8"));
      if (data?.kind === "repo" && typeof data.repo === "string" && data.repo.trim()) {
        const bad = checkRepo(path.resolve(expandHome(data.repo.trim())), (config.language ?? "fr").toLowerCase().startsWith("fr"));
        if (bad) throw new Error(bad);
      }
      r = tryMochi(config, data);
    } catch (e) {
      r = { status: "error", ms: 0, error: (e as Error).message };
    }
    if (opts.json) { console.log(JSON.stringify(r)); return; }
    if (r.status === "ok") console.log(r.output); else { console.error(`✗ ${r.error}`); process.exitCode = 1; }
  });

const team = program.command("team").description("The team lead: a mission for your Mochis, planned by Claude, run on your click");

team
  .command("plan")
  .description("Which Mochis do a mission, in what order (nothing runs)")
  .requiredOption("--goal <base64>", "The mission, in base64")
  .option("--team <name>", "Only this team's Mochis (its lead plans)")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { goal: string; team?: string; json?: boolean }) => {
    const config = loadConfig();
    const { planTeam } = await import("./team.js");
    const { runClaude } = await import("./digest.js");
    try {
      const plan = planTeam(config, Buffer.from(opts.goal, "base64").toString("utf8"), (p, model) => runClaude(p, model), opts.team);
      if (opts.json) { console.log(JSON.stringify(plan)); return; }
      console.log(plan.steps.map((s, i) => `${i + 1}. ${s.id} — ${s.why}`).join("\n") + (plan.note ? `\n\n${plan.note}` : ""));
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

team
  .command("run")
  .description("Run a mission: the Mochis given, one after the other")
  .requiredOption("--goal <base64>", "The mission, in base64")
  .requiredOption("--ids <ids>", "The Mochis, in order, comma-separated")
  .option("--team <name>", "Only this team's Mochis (sent by its lead)")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { goal: string; ids: string; team?: string; json?: boolean }) => {
    const config = loadConfig();
    const { runTeam } = await import("./team.js");
    const steps = runTeam(config, Buffer.from(opts.goal, "base64").toString("utf8"), opts.ids.split(",").map(s => s.trim()).filter(Boolean), {}, opts.team);
    if (opts.json) { console.log(JSON.stringify({ steps })); return; }
    for (const s of steps) console.log(`${s.status === "ok" ? "✓" : "✗"} ${s.id}${s.error ? ` — ${s.error}` : ""}`);
  });

team
  .command("set <name>")
  .description("Put Mochis in a team: --ids (exactly these), or --add (these too); --was renames a team. An empty name takes them out")
  .option("--ids <ids>", "The team's Mochis, comma-separated: the others leave it")
  .option("--add <ids>", "Mochis to add to it, comma-separated")
  .option("--was <name>", "The team's name before (to rename it)")
  .option("--color <hex>", "The team's colour: its lead takes it")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (name: string, opts: { ids?: string; add?: string; was?: string; color?: string; json?: boolean }) => {
    const config = loadConfig();
    const { setTeam } = await import("./mochis.js");
    const list = (s?: string) => s === undefined ? undefined : s.split(",").map(x => x.trim()).filter(Boolean);
    try {
      const r = setTeam(config, name, { ids: list(opts.ids), add: list(opts.add), was: opts.was, color: opts.color });
      if (opts.json) { console.log(JSON.stringify({ ok: true, ...r })); return; }
      console.log(`✓ ${name || "—"} : ${r.members.join(", ") || "—"}`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

team
  .command("lead <name>")
  .description("Give a team its lead: a Mochi that looks at the team's work, sends the right Mochis and writes one report (added off)")
  .option("--schedule <s>", "When it runs: \"weekdays 08:00\", \"daily 08:00\"")
  .option("--color <hex>", "The team's colour, for the lead")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (name: string, opts: { schedule?: string; color?: string; json?: boolean }) => {
    const config = loadConfig();
    const { addPreset } = await import("./mochis.js");
    try {
      const m = addPreset(config, "team-lead", { team: name, schedule: opts.schedule, color: opts.color });
      if (opts.json) { console.log(JSON.stringify({ id: m.id })); return; }
      console.log(`✓ ${m.name} (${m.id}), éteint : « brain mochi enable ${m.id} on » pour le lancer`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

mochi
  .command("schedule <id>")
  .description("Change the time a Mochi wakes up (its days stay): --at 02:00")
  .requiredOption("--at <HH:MM>", "The new time")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, opts: { at: string; json?: boolean }) => {
    const config = loadConfig();
    const { setMochiTime, syncScheduler } = await import("./mochis.js");
    try {
      const m = setMochiTime(config, id, opts.at);
      try { syncScheduler(config, cliPath()); } catch { /* shown by enable */ }
      if (opts.json) { console.log(JSON.stringify({ ok: true, schedule: m.schedule })); return; }
      console.log(`✓ ${m.name} : ${m.schedule}`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

mochi
  .command("snooze <id>")
  .description("Put a Mochi to sleep until a date (a click still runs it), or wake it with --clear")
  .option("--until <iso>", "Asleep until then")
  .option("--clear", "Awake again")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, opts: { until?: string; clear?: boolean; json?: boolean }) => {
    const config = loadConfig();
    const { snoozeMochi } = await import("./mochis.js");
    try {
      if (!opts.clear && !(opts.until && Number.isFinite(Date.parse(opts.until)))) throw new Error("give --until <date> or --clear");
      const m = snoozeMochi(config, id, opts.clear ? "" : opts.until!);
      if (opts.json) { console.log(JSON.stringify({ ok: true, pausedUntil: m.pausedUntil ?? null })); return; }
      console.log(m.pausedUntil ? `✓ ${m.name} : ${m.pausedUntil}` : `✓ ${m.name}`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

mochi
  .command("quiet <id> <channel> <onoff>")
  .description("Stop (on) or start again (off) a Mochi's reports on a channel: notch, phone, telegram, whatsapp")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, channel: string, onoff: string, opts: { json?: boolean }) => {
    const config = loadConfig();
    const { setQuiet } = await import("./mochis.js");
    try {
      const m = setQuiet(config, id, channel, onoff === "on");
      if (opts.json) { console.log(JSON.stringify({ ok: true, quiet: m.quiet })); return; }
      console.log(`✓ ${m.name} : ${m.quiet.join(", ") || "—"}`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

mochi
  .command("notes <id>")
  .description("What a Mochi wrote down after its runs (its notebook)")
  .option("--clear", "Empty its notebook")
  .option("--remove <n>", "Remove one line (its number, from 1)")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, opts: { clear?: boolean; remove?: string; json?: boolean }) => {
    const config = loadConfig();
    const { readNotes, writeNotes } = await import("./mochis.js");
    let notes = readNotes(config, id);
    if (opts.clear) notes = [];
    const n = Number(opts.remove);
    if (Number.isInteger(n) && n >= 1 && n <= notes.length) notes.splice(n - 1, 1);
    if (opts.clear || opts.remove) writeNotes(config, id, notes);
    if (opts.json) { console.log(JSON.stringify({ notes })); return; }
    console.log(notes.length ? notes.map((l, i) => `${i + 1}. ${l}`).join("\n") : "—");
  });

mochi
  .command("export <ids...>")
  .description("Write Mochis to a .mochis.json file, to share them (no repository path, no keys)")
  .requiredOption("--out <file>", "The file to write")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (ids: string[], opts: { out: string; json?: boolean }) => {
    const config = loadConfig();
    const { exportMochis } = await import("./share.js");
    try {
      const f = exportMochis(config, ids);
      const out = path.resolve(expandHome(opts.out));
      fs.writeFileSync(out, JSON.stringify(f, null, 2) + "\n", "utf8");
      if (opts.json) { console.log(JSON.stringify({ file: out, count: f.mochis.length })); return; }
      console.log(`✓ ${f.mochis.length} Mochi(s) → ${out}`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

mochi
  .command("import")
  .description("Add the Mochis of a .mochis.json file or a GitHub address (they arrive off)")
  .option("--file <file>", "A .mochis.json file")
  .option("--url <url>", "An https address (a github.com file page works)")
  .option("--repo <path>", "The repository its code Mochis work on")
  .option("--peek", "Only say what it would add")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { file?: string; url?: string; repo?: string; peek?: boolean; json?: boolean }) => {
    const config = loadConfig();
    const { readShared, previewShared, importShared } = await import("./share.js");
    const { syncScheduler } = await import("./mochis.js");
    const { checkRepo } = await import("./agents.js");
    try {
      const f = await readShared({ file: opts.file ? expandHome(opts.file) : undefined, url: opts.url });
      if (opts.peek) {
        const mochis = previewShared(f);
        if (opts.json) { console.log(JSON.stringify({ mochis })); return; }
        for (const m of mochis) console.log(`• ${m.name} (${m.kind}${m.team ? `, ${m.team}` : ""})`);
        return;
      }
      let repo: string | undefined;
      if (opts.repo) {
        repo = path.resolve(expandHome(opts.repo));
        const bad = checkRepo(repo, (config.language ?? "fr").toLowerCase().startsWith("fr"));
        if (bad) throw new Error(bad);
      }
      const added = importShared(config, f, { repo });
      try { syncScheduler(config, cliPath()); } catch { /* shown by enable */ }
      if (opts.json) { console.log(JSON.stringify({ added })); return; }
      console.log(`✓ ${added.join(", ")}`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

mochi
  .command("remove <id>")
  .description("Remove a Mochi (its file goes to .state/mochis-trash/)")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, opts: { json?: boolean }) => {
    const config = loadConfig();
    const { removeMochi, syncScheduler } = await import("./mochis.js");
    const ok = removeMochi(config, id);
    try { syncScheduler(config, cliPath()); } catch { /* nothing left to schedule */ }
    if (opts.json) { console.log(JSON.stringify({ ok })); return; }
    console.log(ok ? `✓ ${id} retiré` : `Mochi introuvable : ${id}`);
  });

mochi
  .command("due")
  .description("Run the Mochis whose time has come, poll the GitHub ones, check Prod Watch (launchd, every 15 minutes)")
  .action(async () => {
    const config = loadConfig();
    const { runDue, runWatches } = await import("./mochis.js");
    const stamp = () => new Date().toISOString();
    for (const r of await runWatches(config)) console.log(`${stamp()} watch ${r.file ?? ""}`);
    // what the Cloud did while the Mac was away, once signed in
    const { pullCloudRuns, readCloudConfig } = await import("./cloud-client.js");
    if (readCloudConfig(config)) {
      try {
        const p = await pullCloudRuns(config);
        if (p.added || p.updated) console.log(`${stamp()} cloud · ${p.added} run(s), ${p.updated} update(s)`);
      } catch (e) { console.log(`${stamp()} cloud · ${(e as Error).message}`); }
    }
    // the GitHub Mochis say what they did even when they had nothing to do; the others only when they ran
    const noted = new Set<string>();
    const ran = runDue(config, {
      onNote: (m, r) => {
        noted.add(r.t + r.status);
        console.log(`${stamp()} ${m.name} (${m.id}) · ${r.status}${r.error ? ` · ${r.error}` : ""}${r.file ? ` · ${r.file}` : ""}`);
      },
    });
    for (const r of ran) if (!noted.has(r.t + r.status)) console.log(`${stamp()} ${r.status} ${r.file ?? r.error ?? ""}`);
    // what waits for a click but no longer matters (closed, merged, a week old): once an hour
    const { pruneAllProposals } = await import("./mochis.js");
    for (const p of pruneAllProposals(config)) {
      if (!p.dropped) continue;
      await tellCloudDropped(config, p.cloudRuns);
      console.log(`${stamp()} ${p.name} (${p.id}) · ${p.dropped} proposal(s) dropped · ${JSON.stringify(p.reasons)}`);
    }
  });

mochi
  .command("presets")
  .description("The ready-made Mochis (Night Shift, CI Fixer, PR Reviewer…) and whether you have them")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { json?: boolean }) => {
    const config = loadConfig();
    const { presetList } = await import("./mochis.js");
    const list = presetList(config);
    if (opts.json) { console.log(JSON.stringify(list)); return; }
    for (const p of list) console.log(`${p.added ? "✓" : " "} ${p.name} (${p.id}) — ${p.pitch}`);
  });

mochi
  .command("add <preset>")
  .description("Add a ready-made Mochi, off (see brain mochi presets)")
  .option("--repo <path>", "The local git repository it works on")
  .option("--urls <list>", "Prod Watch: the addresses to check, separated by commas")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (preset: string, opts: { repo?: string; urls?: string; json?: boolean }) => {
    const config = loadConfig();
    const { addPreset } = await import("./mochis.js");
    const { checkRepo } = await import("./agents.js");
    try {
      const repo = opts.repo ? path.resolve(expandHome(opts.repo)) : undefined;
      const bad = repo ? checkRepo(repo, (config.language ?? "fr").toLowerCase().startsWith("fr")) : null;
      if (bad) throw new Error(bad);
      const m = addPreset(config, preset, { repo, urls: opts.urls });
      if (opts.json) { console.log(JSON.stringify({ id: m.id })); return; }
      console.log(`✓ ${m.name} (${m.id}) ajouté, éteint : « brain mochi enable ${m.id} on » pour le lancer`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

mochi
  .command("apply <id> <t>")
  .description("Do what a Mochi proposed (open the draft PR, post the review or the reply): the click in Coucou")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, t: string, opts: { json?: boolean }) => {
    const config = loadConfig();
    const { applyMochiProposal } = await import("./mochis.js");
    const { decideCloudRun } = await import("./cloud-client.js");
    try {
      const st = (await decideCloudRun(config, id, t, true)) ?? applyMochiProposal(config, id, t);
      if (opts.json) { console.log(JSON.stringify(st)); return; }
      console.log(st.state === "applied" ? `✓ ${st.url ?? "fait"}` : `✗ ${st.error ?? st.state}`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ state: "failed", error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

mochi
  .command("discard <id> <t>")
  .description("Drop what a Mochi proposed (its branch is deleted, nothing was pushed)")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, t: string, opts: { json?: boolean }) => {
    const config = loadConfig();
    const { discardMochiProposal } = await import("./mochis.js");
    const { decideCloudRun } = await import("./cloud-client.js");
    try {
      const st = (await decideCloudRun(config, id, t, false)) ?? discardMochiProposal(config, id, t);
      if (opts.json) { console.log(JSON.stringify(st)); return; }
      console.log("✓ abandonné");
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ state: "failed", error: (e as Error).message })); return; }
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

mochi
  .command("prune [id]")
  .description("Drop what waits for a click but no longer matters: closed or merged PRs and issues, duplicates, older than a week")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string | undefined, opts: { json?: boolean }) => {
    const config = loadConfig();
    const { pruneAllProposals, pruneProposals } = await import("./mochis.js");
    const res = id ? [pruneProposals(config, id, { force: true })].filter(r => r !== null) : pruneAllProposals(config, { force: true });
    for (const r of res) await tellCloudDropped(config, r.cloudRuns);
    if (opts.json) { console.log(JSON.stringify(res)); return; }
    const fr = (config.language ?? "fr").toLowerCase().startsWith("fr");
    const label: Record<string, string> = fr
      ? { closed: "fermées ou mergées", duplicate: "en double", old: "de plus d'une semaine" }
      : { closed: "closed or merged", duplicate: "duplicates", old: "older than a week" };
    let total = 0, kept = 0;
    for (const r of res) {
      total += r.dropped; kept += r.kept;
      // a Mochi with nothing waiting has nothing to say
      if (!r.waiting) continue;
      const why = Object.entries(r.reasons).map(([k, n]) => `${n} ${label[k] ?? k}`).join(", ");
      const gh = r.github ? "" : fr ? " · GitHub injoignable : âge et doublons seulement" : " · GitHub unreachable: age and duplicates only";
      console.log(fr
        ? `  ${r.name} : ${r.dropped} retirée(s)${why ? ` (${why})` : ""}, ${r.kept} en attente${gh}`
        : `  ${r.name}: ${r.dropped} dropped${why ? ` (${why})` : ""}, ${r.kept} waiting${gh}`);
    }
    console.log(fr ? `✓ ${total} proposition(s) retirée(s), ${kept} t'attendent encore` : `✓ ${total} proposal(s) dropped, ${kept} still wait for you`);
  });

mochi
  .command("key")
  .description("Store an Anthropic API key in the macOS Keychain, for the Mochis set to access: api")
  .action(async () => {
    const { storeApiKeyInteractive } = await import("./mochis.js");
    console.log("Colle ta clé API Anthropic (elle ne s'affiche pas) :");
    console.log(storeApiKeyInteractive() ? "✓ Clé rangée dans le Trousseau (« Coucou Mochis »)." : "✗ La clé n'a pas été enregistrée.");
  });

program
  .command("skill <id>")
  .description("Write a skill draft from the conversations of one pattern (see brain patterns)")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, opts: { json?: boolean }) => {
    const config = loadConfig();
    const { generateSkill } = await import("./patterns.js");
    const { runClaude } = await import("./digest.js");
    if (!opts.json) console.log("\n  Claude relit les conversations de cette tâche et écrit le skill (1 à 3 minutes)…");
    try {
      const r = generateSkill(config, id, (prompt, model) => runClaude(prompt, model));
      if (opts.json) { console.log(JSON.stringify(r)); return; }
      console.log(`\n✓ Brouillon écrit : ${r.path}\n  Relis-le, puis « brain install-skill ${id} ».\n`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }   // the app shows the message
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

program
  .command("install-skill <id>")
  .description("Install a reviewed skill draft in ~/.claude/skills (an existing one is backed up first)")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string, opts: { json?: boolean }) => {
    const config = loadConfig();
    const { installSkill } = await import("./patterns.js");
    try {
      const r = installSkill(config, id);
      if (opts.json) { console.log(JSON.stringify(r)); return; }
      console.log(`\n✓ Installé : ${r.path}${r.backup ? `\n  Ancienne version gardée : ${r.backup}` : ""}\n`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }   // the app shows the message
      console.error(`✗ ${(e as Error).message}`); process.exitCode = 1;
    }
  });

// ── status ────────────────────────────────────────────────────────────────────

program
  .command("status")
  .description("Show current brain status: depth, raw index, manifest progress, pause")
  .option("--json", "Output raw JSON for programmatic use (Coucou app)")
  .action(async (opts: { json?: boolean }) => {
    const config = loadConfig();
    const { getRawStats, rawDbPath } = await import("./rawindex.js");
    const brainBase = expandHome(config.brainPath);

    // Raw index stats
    const rawIndex = getRawStats(config);

    // Manifest stats (optional — may not exist at Level 1)
    let manifestStats: {
      sessions: { total: number; done: number; pending: number; failed: number; ignored: number };
      conversations: { total: number; done: number };
    } | null = null;

    const manifestPath = path.join(brainBase, ".state", "manifest.db");
    if (fs.existsSync(manifestPath)) {
      try {
        const { Manifest } = await import("./manifest.js");
        const manifest = new Manifest(config.brainPath);
        const sessions = manifest.getAllSessions();
        const convs = manifest.getAllDesktopConversations?.() ?? [];
        manifest.close();

        manifestStats = {
          sessions: {
            total: sessions.length,
            done: sessions.filter((s) => s.status === "done").length,
            pending: sessions.filter((s) => s.status === "pending").length,
            failed: sessions.filter((s) => s.status === "failed").length,
            ignored: sessions.filter((s) => s.status === "ignored").length,
          },
          conversations: {
            total: convs.length,
            done: convs.filter((c) => c.status === "done").length,
          },
        };
      } catch {}
    }

    // Pause status
    const pausedFlag = path.join(brainBase, ".state", "paused");
    const pause = fs.existsSync(pausedFlag)
      ? fs.readFileSync(pausedFlag, "utf8").trim()
      : null;

    const status = {
      depth: config.depth ?? "search",
      rawIndex,
      manifest: manifestStats,
      pause,
      dailyLimit: dailyLimitOf(config),
      concurrency: config.concurrency ?? 3,
      digest: readProgress(config),
      digestedToday: digestedToday(config),
    };

    if (opts.json) {
      console.log(JSON.stringify(status));
      return;
    }

    console.log(`\n🧠 Brain status`);
    console.log(`   Depth: ${status.depth}`);
    if (rawIndex) {
      console.log(`   Raw index: ${rawIndex.messages.toLocaleString()} messages · ${rawIndex.conversations} conversations · ${rawIndex.sessions} sessions`);
    } else {
      console.log(`   Raw index: absent (lance "brain index")`);
    }
    if (manifestStats) {
      const s = manifestStats.sessions;
      console.log(`   Sessions: ${s.total} total · ${s.done} digérées · ${s.pending} pending · ${s.failed} échouées`);
    }
    if (pause) {
      console.log(`   ⏸ En pause depuis ${pause.slice(0, 16)} UTC`);
    } else {
      console.log(`   Pause: non`);
    }
    console.log();
  });

// ── import (Level 1 — raw FTS, alias for index --claude-export) ───────────────

program
  .command("import <zip>")
  .description("Import a Claude.ai, ChatGPT or DeepSeek conversations export (zip or folder) into the raw FTS index")
  .option("--json", "Output result as JSON")
  .action(async (zip: string, opts: { json?: boolean }) => {
    const config = loadConfig();
    assertNoRemote(config.brainPath);
    const { rebuildRawIndex } = await import("./rawindex.js");

    const resolved = expandHome(zip);
    if (!fs.existsSync(resolved)) {
      if (opts.json) {
        console.log(JSON.stringify({ error: "file_not_found", path: resolved }));
      } else {
        console.error(`Fichier introuvable : ${resolved}`);
        process.exitCode = 1;
      }
      return;
    }

    const result = rebuildRawIndex(config, {
      claudeExportPath: zip,
      onProgress: opts.json ? undefined : (msg) => console.log(msg),
    });

    if (opts.json) {
      console.log(JSON.stringify({
        ok: true,
        conversations: result.conversations,
        sessions: result.sessions,
        messages: result.messages,
        durationMs: result.durationMs,
      }));
    } else {
      const secs = (result.durationMs / 1000).toFixed(1);
      console.log(`\n✓ Import terminé en ${secs}s`);
      console.log(`  Conversations : ${result.conversations}`);
      console.log(`  Sessions      : ${result.sessions}`);
      console.log(`  Messages      : ${result.messages.toLocaleString()}`);
    }
  });

// ── config set ────────────────────────────────────────────────────────────────

{
  const configCmd = program
    .command("config")
    .description("Read or modify brain configuration");

  configCmd
    .command("set <key> <value>")
    .description("Set a config value in ~/CoucouBrain/.state/config.json (keys: depth, dailyLimit, concurrency)")
    .option("--json", "Output result as JSON")
    .action(async (key: string, value: string, opts: { json?: boolean }) => {
      const validKeys = ["depth", "dailyLimit", "concurrency"];
      if (!validKeys.includes(key)) {
        if (opts.json) {
          console.log(JSON.stringify({ error: "invalid_key", key, validKeys }));
        } else {
          console.error(`Clé invalide : ${key}. Valeurs acceptées : ${validKeys.join(", ")}`);
          process.exitCode = 1;
        }
        return;
      }

      // Type coerce
      let coerced: string | number;
      if (key === "depth") {
        if (!["search", "live", "full"].includes(value)) {
          if (opts.json) {
            console.log(JSON.stringify({ error: "invalid_value", key, value }));
          } else {
            console.error(`Valeur invalide pour depth : ${value}. Valeurs acceptées : search, live, full`);
            process.exitCode = 1;
          }
          return;
        }
        coerced = value;
      } else {
        coerced = parseInt(value, 10);
        if (isNaN(coerced) || coerced < 0) {
          if (opts.json) {
            console.log(JSON.stringify({ error: "invalid_value", key, value }));
          } else {
            console.error(`Valeur invalide : ${value} (attendu nombre positif)`);
            process.exitCode = 1;
          }
          return;
        }
      }

      // Write to the user's ~/CoucouBrain/.state/config.json (kept across npm updates)
      const { userConfigPath } = await import("./config.js");
      const localPath = userConfigPath(loadConfig().brainPath);
      fs.mkdirSync(path.dirname(localPath), { recursive: true });
      let local: Record<string, unknown> = {};
      if (fs.existsSync(localPath)) {
        try { local = JSON.parse(fs.readFileSync(localPath, "utf8")); } catch {}
      }
      local[key] = coerced;
      fs.writeFileSync(localPath, JSON.stringify(local, null, 2) + "\n", "utf8");

      if (opts.json) {
        console.log(JSON.stringify({ ok: true, key, value: coerced }));
      } else {
        console.log(`✓ ${key} = ${coerced} (${localPath.replace(os.homedir(), "~")})`);
      }
    });
}

// ── wipe ──────────────────────────────────────────────────────────────────────

program
  .command("wipe")
  .description("Delete the raw FTS index (raw.db). Does not affect LLM digestion state.")
  .option("--yes", "Required to actually run the wipe")
  .option("--json", "Output result as JSON")
  .action(async (opts: { yes?: boolean; json?: boolean }) => {
    const config = loadConfig();
    const { rawDbPath } = await import("./rawindex.js");

    if (!opts.yes) {
      if (opts.json) {
        console.log(JSON.stringify({ error: "confirm_required", hint: "add --yes" }));
      } else {
        console.log("Ajoute --yes pour effectuer la suppression de raw.db.");
        console.log("Cela efface l'index de recherche brut. Lance 'brain index' pour le reconstruire.");
      }
      return;
    }

    const dbPath = rawDbPath(config);
    const resolved = expandHome(dbPath);
    if (!fs.existsSync(resolved)) {
      if (opts.json) {
        console.log(JSON.stringify({ ok: true, wiped: false, hint: "index_already_absent" }));
      } else {
        console.log("Index raw déjà absent.");
      }
      return;
    }

    fs.unlinkSync(resolved);

    if (opts.json) {
      console.log(JSON.stringify({ ok: true, wiped: true }));
    } else {
      console.log("✓ raw.db supprimé. Lance 'brain index' pour reconstruire.");
    }
  });

// ── fts ───────────────────────────────────────────────────────────────────────

program
  .command("fts <query>")
  .description("Test FTS search directly (debug)")
  .option("--project <slug>", "Current project slug for boost")
  .option("--limit <n>", "Max results", parseInt)
  .action(async (query: string, opts: { project?: string; limit?: number }) => {
    const config = loadConfig();
    const { searchFts: sfts, buildFtsQuery } = await import("./fts.js");
    const ftsQuery = buildFtsQuery(query);
    console.log("FTS query:", ftsQuery ?? "(vide — pas assez de termes)");
    if (!ftsQuery) return;
    const results = sfts(config, query, { project: opts.project, limit: opts.limit ?? 10, threshold: -0.1 });
    if (results.length === 0) {
      console.log("Aucun résultat.");
      return;
    }
    for (const r of results) {
      const mark = r.isCorrection ? "CORRECTION" : r.kind;
      const warn = r.statut === "❌" || r.statut === "⚠️" ? ` ${r.statut}` : "";
      console.log(`  [${mark}${warn}] ${r.sourceProject.replace(/^proj_/, "")}  score=${r.score.toFixed(3)}`);
      console.log(`    ${r.texte.slice(0, 120)}`);
    }
  });

// ── connect ───────────────────────────────────────────────────────────────────

program
  .command("connect [id] [state]")
  .description("Plug the memory into an AI (Claude Code, Codex, Cursor, Gemini, Antigravity, Qwen…): list, or `connect <id> on|off` (shows the change; --yes writes it, after a dated backup)")
  .option("--yes", "Write the change")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (id: string | undefined, state: string | undefined, opts: { yes?: boolean; json?: boolean }) => {
    const { listTargets, plan, apply } = await import("./connect.js");
    if (!id) {
      const targets = listTargets();
      if (opts.json) { console.log(JSON.stringify({ targets })); return; }
      for (const t of targets) {
        const mark = t.kind === "export" ? "↓" : t.connected ? "✓" : t.installed ? "·" : " ";
        console.log(`${mark} ${t.id.padEnd(15)} ${t.name}${t.kind === "export" ? "  (export → brain import)" : t.installed ? "" : "  (not installed)"}`);
      }
      return;
    }
    if (state !== "on" && state !== "off") {
      console.error("brain connect <id> on|off");
      process.exitCode = 1;
      return;
    }
    try {
      if (!opts.yes) {
        const p = plan(id, state === "on");
        if (opts.json) { console.log(JSON.stringify(p)); return; }
        console.log(p.same ? `${p.file}: nothing to change` : `${p.file}\n--- before\n${p.before}\n--- after\n${p.after}\n(brain connect ${id} ${state} --yes to write it)`);
        return;
      }
      const r = apply(id, state === "on");
      if (opts.json) { console.log(JSON.stringify(r)); return; }
      console.log(r.error ? `⚠️  ${r.error}` : `✓ ${r.file}${r.backup ? ` (backup: ${r.backup})` : ""}`);
    } catch (e) {
      if (opts.json) { console.log(JSON.stringify({ error: (e as Error).message })); return; }
      console.error((e as Error).message);
      process.exitCode = 1;
    }
  });

// ── doctor ────────────────────────────────────────────────────────────────────

program
  .command("doctor")
  .description("Health check: MCP server, hooks, launchd, last ingest, pause status")
  .action(async () => {
    const config = loadConfig();
    const base = expandHome(config.brainPath);
    const { spawnSync } = await import("node:child_process");

    console.log("\n🩺 CoucouBrain Doctor\n");

    // ── 1. MCP server ─────────────────────────────────────────────────────────
    // Registered via `claude mcp add --scope user` → stored in ~/.claude.json (not settings.json)
    let hasMcp = false;
    const claudeJsonPath = path.join(
      process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.HOME ?? "~", ".claude"),
      "..",
      ".claude.json"
    );
    try {
      const claudeJson = JSON.parse(fs.readFileSync(claudeJsonPath, "utf8"));
      const servers = claudeJson?.mcpServers ?? {};
      hasMcp = "coucou-brain" in servers;
      if (!hasMcp) {
        // Also try via `claude mcp list` output as fallback
        const mcpCheck = spawnSync(claudeCommand().cmd, [...claudeCommand().args, "mcp", "list"], { encoding: "utf8", timeout: 5000 });
        hasMcp = (mcpCheck.stdout ?? "").includes("coucou-brain");
      }
    } catch {}
    console.log(hasMcp
      ? "  [✓] MCP server : coucou-brain enregistré (~/.claude.json)"
      : "  [✗] MCP server : coucou-brain ABSENT — lancez :\n      claude mcp add --scope user coucou-brain -- brain mcp");

    // ── 2. FTS index ─────────────────────────────────────────────────────────
    const ftsPath = path.join(base, ".state", "fts.db");
    if (fs.existsSync(ftsPath)) {
      const stat = fs.statSync(ftsPath);
      const ageMin = Math.round((Date.now() - stat.mtimeMs) / 60000);
      console.log(`  [✓] Index FTS : ${ftsPath} (${ageMin} min)`);
    } else {
      console.log("  [✗] Index FTS : absent — lancez `brain rebuild` ou `brain ingest`");
    }

    // ── 3. Hooks config ───────────────────────────────────────────────────────
    const claudeDir = process.env.CLAUDE_CONFIG_DIR ?? `${process.env.HOME}/.claude`;
    const hooksConfigPath = `${claudeDir}/brain-hooks.json`;
    if (fs.existsSync(hooksConfigPath)) {
      const cfg = JSON.parse(fs.readFileSync(hooksConfigPath, "utf8")) as { updatedAt?: string };
      console.log(`  [✓] Hooks config : ${hooksConfigPath} (${cfg.updatedAt?.slice(0, 16) ?? "?"} UTC)`);
    } else {
      console.log("  [✗] Hooks config : absente — lancez `brain rebuild`");
    }

    // ── 4. Hook smoke test ────────────────────────────────────────────────────
    const hooksDir = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "hooks");
    const hookScript = path.join(hooksDir, "brain-session-start.js");
    if (fs.existsSync(hookScript)) {
      const fakeInput = JSON.stringify({ session_id: "test-doctor", cwd: process.cwd() });
      const hookRun = spawnSync("node", [hookScript], {
        input: fakeInput,
        encoding: "utf8",
        timeout: 8000,
        env: { ...process.env, COUCOU_BRAIN_INTERNAL: undefined },
      });
      if (hookRun.status === 0) {
        const tokens = Math.round((hookRun.stdout ?? "").length / 4);
        console.log(`  [✓] SessionStart hook : OK (${tokens} tokens injectés)`);
      } else {
        console.log(`  [✗] SessionStart hook : ERREUR (exit ${hookRun.status})\n      ${hookRun.stderr?.slice(0, 200)}`);
      }
    } else {
      console.log(`  [✗] SessionStart hook : ${hookScript} introuvable`);
    }

    // ── 5. LaunchD ────────────────────────────────────────────────────────────
    const launchd = spawnSync("launchctl", ["list", "fr.louisraille.brain-ingest"], {
      encoding: "utf8", timeout: 5000,
    });
    if (launchd.status === 0) {
      console.log("  [✓] LaunchD : fr.louisraille.brain-ingest chargé");
    } else {
      console.log("  [✗] LaunchD : non chargé — voir brain/launchd/fr.louisraille.brain-ingest.plist");
    }

    // ── 6. Last ingest ────────────────────────────────────────────────────────
    const dbPath = path.join(base, ".state", "manifest.db");
    if (fs.existsSync(dbPath)) {
      const stat = fs.statSync(dbPath);
      const ageH = Math.round((Date.now() - stat.mtimeMs) / 3600000);
      console.log(`  [✓] Dernière ingestion : il y a ${ageH}h (${stat.mtime.toISOString().slice(0, 16)} UTC)`);
    } else {
      console.log("  [✗] manifest.db absent — aucune ingestion effectuée");
    }

    // ── 7. Pause status ───────────────────────────────────────────────────────
    const pausedFlag = path.join(base, ".state", "paused");
    if (fs.existsSync(pausedFlag)) {
      const since = fs.readFileSync(pausedFlag, "utf8").slice(0, 16);
      console.log(`  [⏸] Brain en PAUSE depuis ${since} UTC — lancez 'brain resume' pour réactiver`);
    } else {
      console.log("  [✓] Pause : désactivée (hooks actifs)");
    }

    // ── 8. Hook log ───────────────────────────────────────────────────────────
    const logPath = path.join(base, ".state", "logs", "hooks.log");
    if (fs.existsSync(logPath)) {
      const lines = fs.readFileSync(logPath, "utf8").split("\n").filter(Boolean);
      const last10 = lines.slice(-10);
      console.log(`\n  Journal hooks (dernières ${last10.length} lignes) :`);
      last10.forEach((l) => console.log(`    ${l}`));
    } else {
      console.log("\n  Journal hooks : absent (aucun hook n'a encore tourné)");
    }

    console.log();
  });

// ── cloud (prototype) ─────────────────────────────────────────────────────────

const cloud = program.command("cloud").description("Coucou Cloud prototype: Mochis on Claude Managed Agents");

cloud
  .command("try <id>")
  .description("Run a repo Mochi once on Managed Agents with the Keychain API key; posts nothing")
  .option("--pr <number>", "The pull request to review")
  .option("--budget <usd>", "Spend ceiling for the session, in USD", "1")
  .option("--json", "Output JSON")
  .action(async (id: string, opts: { pr?: string; budget: string; json?: boolean }) => {
    const config = loadConfig();
    const { tryOnCloud } = await import("./cloud.js");
    try {
      const r = await tryOnCloud(config, id, {
        pr: opts.pr ? parseInt(opts.pr, 10) : undefined,
        budgetCents: Math.round(parseFloat(opts.budget) * 100),
        log: opts.json ? undefined : (l) => console.error(l),
      });
      if (opts.json) { console.log(JSON.stringify(r)); return; }
      console.log(r.text || "(pas de message final)");
      const cost = r.costUsd !== null ? `$${r.costUsd.toFixed(2)}` : "coût pas encore connu";
      const time = r.activeSeconds !== null ? `${Math.round(r.activeSeconds / 60 * 10) / 10} min actives` : "";
      console.error(`\n— ${cost} · ${r.turns} appels au modèle · ${time} · ${r.status}${r.stopReason ? ` (${r.stopReason})` : ""} · session ${r.sessionId}`);
      const counts = r.tools.reduce<Record<string, number>>((a, t) => ({ ...a, [t]: (a[t] ?? 0) + 1 }), {});
      if (r.tools.length) console.error(`— outils : ${Object.entries(counts).map(([t, n]) => `${t} ×${n}`).join(", ")}`);
    } catch (e) {
      console.error(`✗ ${(e as Error).message}`);
      process.exitCode = 1;
    }
  });

const fail = (opts: { json?: boolean }, e: unknown) => {
  const message = (e as Error).message;
  if (opts.json) console.log(JSON.stringify({ error: message }));
  else { console.error(`✗ ${message}`); process.exitCode = 1; }
};

cloud
  .command("login")
  .description("Sign in to Coucou Cloud with GitHub (the Coucou Cloud app's device flow)")
  .option("--url <url>", "The Cloud's address (default: brain.config.json cloudUrl)")
  .option("--client-id <id>", "The Coucou Cloud GitHub App's client id (default: cloudClientId)")
  .action(async (opts: { url?: string; clientId?: string }) => {
    const { cloudLogin } = await import("./cloud-client.js");
    try {
      const r = await cloudLogin(loadConfig(), { url: opts.url, clientId: opts.clientId });
      console.log(`✓ Connecté au Cloud en tant que ${r.login}`);
      console.log(r.installations.length ? `  App GitHub installée pour : ${r.installations.join(", ")}` : "  L'app GitHub Coucou Cloud n'est installée nulle part encore : installe-la sur tes dépôts.");
    } catch (e) { fail({}, e); }
  });

cloud
  .command("login-start")
  .description("First half of the sign-in, for the app: the code to type on github.com (JSON)")
  .action(async () => {
    const { cloudLoginStart } = await import("./cloud-client.js");
    try { console.log(JSON.stringify(await cloudLoginStart(loadConfig()))); } catch (e) { fail({ json: true }, e); }
  });

cloud
  .command("login-finish <deviceCode>")
  .description("Second half, for the app: wait until the code is typed, then sign in (JSON)")
  .option("--interval <s>", "Seconds between checks, as login-start said", "5")
  .option("--expires-in <s>", "Seconds the code lives, as login-start said", "900")
  .action(async (deviceCode: string, opts: { interval: string; expiresIn: string }) => {
    const { cloudLoginFinish } = await import("./cloud-client.js");
    try {
      console.log(JSON.stringify(await cloudLoginFinish(loadConfig(), { deviceCode, interval: Number(opts.interval) || 5, expiresIn: Number(opts.expiresIn) || 900 })));
    } catch (e) { fail({ json: true }, e); }
  });

cloud
  .command("status")
  .description("Where the Cloud stands: signed in, key, installations, Cloud Mochis, this month's runs")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { json?: boolean }) => {
    const { cloudStatus } = await import("./cloud-client.js");
    const st = await cloudStatus(loadConfig());
    if (opts.json) { console.log(JSON.stringify(st)); return; }
    console.log(st.signedIn ? `Connecté : ${st.login} · ${st.reachable ? "Cloud joignable" : `Cloud injoignable (${st.error ?? "?"})`}` : "Pas connecté : brain cloud login");
    if (st.signedIn) {
      console.log(`Clé API dans le Cloud : ${st.keyInCloud ? "oui" : "non (brain cloud key)"}`);
      console.log(`App GitHub installée pour : ${st.installations.join(", ") || "personne"}`);
    }
    for (const m of st.mochis.filter(m => m.cloud)) console.log(`☁︎ ${m.name} (${m.id})`);
    console.log(`Ce mois : ${st.month.runs} run(s), $${st.month.costUsd.toFixed(2)}, ${st.month.waiting} en attente`);
  });

cloud
  .command("key")
  .description("Hand the Cloud the Anthropic API key from the Keychain (brain mochi key), or from stdin; the Cloud checks it, then seals it")
  .option("--stdin", "Read the key from stdin (the app), never from the command line")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { stdin?: boolean; json?: boolean }) => {
    const { cloudKey } = await import("./cloud-client.js");
    try {
      let key: string | null | undefined = undefined;
      if (opts.stdin) {
        const chunks: Buffer[] = [];
        for await (const c of process.stdin) chunks.push(c as Buffer);
        key = Buffer.concat(chunks).toString("utf8").trim() || null;
      }
      await cloudKey(loadConfig(), {}, key === undefined ? undefined : key);
      if (opts.json) console.log(JSON.stringify({ ok: true })); else console.log("✓ Clé envoyée au Cloud, vérifiée et chiffrée");
    } catch (e) { fail(opts, e); }
  });

for (const [name, toCloud, what] of [["add", true, "Move a Mochi to the Cloud: the Mac stops watching GitHub for it"], ["remove", false, "Bring a Mochi back to the Mac"]] as const) {
  cloud
    .command(`${name} <id>`)
    .description(what)
    .option("--json", "Output JSON (Coucou app)")
    .action(async (id: string, opts: { json?: boolean }) => {
      const { cloudMove } = await import("./cloud-client.js");
      try {
        const n = await cloudMove(loadConfig(), id, toCloud);
        if (opts.json) { console.log(JSON.stringify({ ok: true, mochis: n })); return; }
        console.log(toCloud ? `✓ ${id} tourne dans le Cloud (${n} Mochi${n > 1 ? "s" : ""} au total)` : `✓ ${id} revient sur le Mac`);
      } catch (e) { fail(opts, e); }
    });
}

for (const [name, what, desc] of [["subscribe", "checkout", "Open Stripe Checkout for an offer (default: the Cloud with your key)"], ["billing", "portal", "Open Stripe's customer portal: card, invoices, cancel"]] as const) {
  cloud
    .command(name)
    .description(desc)
    .option("--plan <id>", "The offer (byok)", "byok")
    .option("--json", "Output JSON (Coucou app): { url }, the app opens it")
    .action(async (opts: { plan: string; json?: boolean }) => {
      const { cloudBilling } = await import("./cloud-client.js");
      try {
        const url = await cloudBilling(loadConfig(), what, opts.plan);
        if (opts.json) { console.log(JSON.stringify({ url })); return; }
        console.log(url);
        if (process.platform === "darwin") (await import("node:child_process")).spawnSync("open", [url]);
      } catch (e) { fail(opts, e); }
    });
}

cloud
  .command("pull")
  .description("Bring the Cloud's finished runs to the Mac now (brain mochi due does it every 15 minutes)")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { json?: boolean }) => {
    const { pullCloudRuns } = await import("./cloud-client.js");
    try {
      const p = await pullCloudRuns(loadConfig());
      if (opts.json) { console.log(JSON.stringify(p)); return; }
      console.log(`✓ ${p.added} run(s) du Cloud ajouté(s), ${p.updated} mis à jour`);
    } catch (e) { fail(opts, e); }
  });

cloud
  .command("runs")
  .description("The Cloud's last runs and what waits for a click")
  .option("--json", "Output JSON (Coucou app)")
  .action(async (opts: { json?: boolean }) => {
    const { cloudRuns } = await import("./cloud-client.js");
    try {
      const runs = await cloudRuns(loadConfig());
      if (opts.json) { console.log(JSON.stringify(runs)); return; }
      if (!runs.length) { console.log("Aucun run dans le Cloud pour l'instant."); return; }
      for (const r of runs) {
        const what = r.item_number ? `${r.repo}#${r.item_number}` : r.repo;
        const cost = r.cost_usd !== null ? `$${r.cost_usd.toFixed(2)}` : "—";
        const state = r.proposal_state ?? r.error ?? "";
        console.log(`${r.started_at.slice(0, 16).replace("T", " ")}  ${r.status}  ${r.mochi_id}  ${what}  ${cost}  ${state}  ${r.id}`);
      }
    } catch (e) { fail(opts, e); }
  });

for (const [name, apply] of [["post", true], ["discard", false]] as const) {
  cloud
    .command(`${name} <runId>`)
    .description(apply ? "Post what a Cloud run proposes (the review), on GitHub" : "Drop what a Cloud run proposes")
    .action(async (runId: string) => {
      const { cloudDecide } = await import("./cloud-client.js");
      try {
        const r = await cloudDecide(loadConfig(), runId, apply);
        console.log(apply ? `✓ Posté : ${r.url}` : "✓ Abandonné");
      } catch (e) { fail({}, e); }
    });
}

program.parse();
