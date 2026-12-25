import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import type { BrainConfig } from "../src/config.js";
import { rawDbPath } from "../src/rawindex.js";
import {
  briefContext, isDue, loadMochi, loadMochis, mochiStatuses, mochisDir, nextSlot, parseSchedule,
  plistContent, readRuns, runDue, runMochi, setEnabled, slotToday, type Mochi,
} from "../src/mochis.js";

let dir: string;
let config: BrainConfig;
// local times: the schedule is in the Mac's time zone
const at = (d: string) => new Date(d);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mochis"));
  config = {
    brainPath: dir, claudeProjectsPath: path.join(dir, "none"), repoPaths: [],
    chunkModel: "sonnet", mergeModel: "opus", maxChunkTokens: 100000, language: "fr", repoAliases: {},
  };
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const fake = (out = "## Ce qui a bougé\n- coucou : la page Usage") => {
  const prompts: string[] = [];
  const llm = (p: string, _m: Mochi) => { prompts.push(p); return out; };
  return { llm, prompts };
};

describe("mochis", () => {
  it("writes the morning brief the first time, off, and reads it back", () => {
    const list = loadMochis(config);
    expect(list.map(m => m.id)).toEqual(["brief-du-matin"]);
    expect(list[0]).toMatchObject({ name: "Brief du matin", schedule: "daily 08:30", level: "lire", enabled: false, budget: 3, access: "subscription" });
    expect(list[0]!.instructions).toContain("## À vérifier");
  });

  it("turns on and off without touching the rest of the file", () => {
    loadMochis(config);
    const file = path.join(mochisDir(config), "brief-du-matin.md");
    const before = fs.readFileSync(file, "utf8");
    expect(setEnabled(config, "brief-du-matin", true)).toBe(true);
    expect(loadMochi(config, "brief-du-matin")!.enabled).toBe(true);
    setEnabled(config, "brief-du-matin", false);
    expect(fs.readFileSync(file, "utf8")).toBe(before);
    expect(setEnabled(config, "nope", true)).toBe(false);
  });

  it("schedules: today's slot once passed, weekdays skip the weekend, the next one", () => {
    const s = parseSchedule("daily 08:30")!;
    expect(slotToday(s, at("2026-11-28T08:00:00"))).toBeNull();
    expect(slotToday(s, at("2026-11-28T09:00:00"))!.getHours()).toBe(8);
    const w = parseSchedule("weekdays 08:30")!;
    expect(slotToday(w, at("2026-11-28T09:00:00"))).toBeNull();          // a Saturday
    expect(nextSlot(w, at("2026-11-28T09:00:00")).getDay()).toBe(1);      // Monday
    expect(parseSchedule("manual")).toBeNull();
    expect(parseSchedule("daily 25:00")).toBeNull();
  });

  it("is due once a day after its time, catching up after sleep, within its budget", () => {
    loadMochis(config);
    setEnabled(config, "brief-du-matin", true);
    const m = loadMochi(config, "brief-du-matin")!;
    expect(isDue(m, [], at("2026-11-28T08:00:00"))).toBe(false);
    expect(isDue(m, [], at("2026-11-28T10:30:00"))).toBe(true);           // asleep at 8:30, wakes at 10:30
    const ran = [{ t: at("2026-11-28T10:31:00").toISOString(), trigger: "schedule" as const, status: "ok" as const, ms: 1 }];
    expect(isDue(m, ran, at("2026-11-28T11:00:00"))).toBe(false);
    expect(isDue({ ...m, enabled: false }, [], at("2026-11-28T10:30:00"))).toBe(false);
    const three = Array.from({ length: 3 }, (_, i) => ({ t: at(`2026-11-28T0${i + 5}:00:00`).toISOString(), trigger: "manual" as const, status: "ok" as const, ms: 1 }));
    expect(isDue(m, three, at("2026-11-28T10:30:00"))).toBe(false);       // the day's budget is spent
  });

  it("runs: writes the result, logs it, reads memory since the last run", () => {
    const proj = path.join(dir, ".state", "proj");
    fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(proj, "proj_coucou.json"), JSON.stringify({ id: "proj_coucou", elements: [
      { id: "tach_a", kind: "tâche", texte: "Finir la page Mochis", date: "2026-11-27", sources: [], projets: [] },
      { id: "dec_b", kind: "décision", texte: "Les agents s'appellent des Mochis", date: "2026-11-28", sources: [], projets: [] },
      { id: "mes_c", kind: "mesure", texte: "CA 2 000 €", date: "2026-11-28", sources: [], projets: [] },
    ] }));
    const { llm, prompts } = fake();
    const r = runMochi(config, "brief-du-matin", { now: at("2026-11-28T08:40:00"), llm });
    expect(r.status).toBe("ok");
    expect(fs.readFileSync(r.file!, "utf8")).toContain("la page Usage");
    expect(prompts[0]).toContain("Les agents s'appellent des Mochis");
    expect(prompts[0]).toContain("Finir la page Mochis");
    expect(prompts[0]).not.toContain("2 000 €");                          // never the money
    expect(prompts[0]).toContain("## À vérifier");                         // its instructions
    expect(readRuns(config, "brief-du-matin")).toHaveLength(1);
    expect(mochiStatuses(config, at("2026-11-28T09:00:00"))[0]).toMatchObject({ runsToday: 1, running: false, last: { status: "ok" } });
  });

  it("an error is logged, not thrown; the budget stops the next runs", () => {
    loadMochis(config);
    const boom = () => { throw new Error("quota"); };
    expect(runMochi(config, "brief-du-matin", { now: at("2026-11-28T08:40:00"), llm: boom })).toMatchObject({ status: "error", error: "quota" });
    const { llm } = fake();
    runMochi(config, "brief-du-matin", { now: at("2026-11-28T09:00:00"), llm });
    runMochi(config, "brief-du-matin", { now: at("2026-11-28T09:10:00"), llm });
    expect(runMochi(config, "brief-du-matin", { now: at("2026-11-28T09:20:00"), llm }).status).toBe("skipped");
  });

  it("runDue runs only what is on and due", () => {
    loadMochis(config);
    const { llm, prompts } = fake();
    expect(runDue(config, { now: at("2026-11-28T09:00:00"), llm })).toHaveLength(0);   // off
    setEnabled(config, "brief-du-matin", true);
    expect(runDue(config, { now: at("2026-11-28T09:00:00"), llm })).toHaveLength(1);
    expect(runDue(config, { now: at("2026-11-28T09:15:00"), llm })).toHaveLength(0);   // already ran today
    expect(prompts).toHaveLength(1);
  });

  it("the brief reads the conversations since then from the raw index", () => {
    const p = rawDbPath(config);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const db = new Database(p);
    db.exec(`CREATE VIRTUAL TABLE raw_messages USING fts5(conv_id UNINDEXED, conv_title UNINDEXED, conv_date UNINDEXED,
      conv_link UNINDEXED, msg_index UNINDEXED, role UNINDEXED, source UNINDEXED, project UNINDEXED, text)`);
    const ins = db.prepare(`INSERT INTO raw_messages VALUES (?, ?, ?, '', 0, 'human', 'session', 'coucou', ?)`);
    ins.run("a", "Page Mochis", "2026-11-28T07:00:00.000Z", "Construis la page Mochis");
    ins.run("b", "Vieux sujet", "2026-11-20T07:00:00.000Z", "Ancien");
    db.close();
    const ctx = briefContext(config, at("2026-11-27T08:30:00"), at("2026-11-28T08:40:00"));
    expect(ctx).toContain("Page Mochis — Construis la page Mochis");
    expect(ctx).not.toContain("Vieux sujet");
  });

  it("the launchd agent runs `brain mochi due` every 15 minutes with the node that built brain", () => {
    const xml = plistContent(config, "/opt/homebrew/bin/node", "/Users/x/coucou/brain/dist/cli.js");
    expect(xml).toContain("<string>mochi</string><string>due</string>");
    expect(xml).toContain("<integer>900</integer>");
    expect(xml).toContain("/opt/homebrew/bin/node");
    expect(xml).toContain("COUCOU_BRAIN_INTERNAL");
  });
});

describe("creating Mochis", () => {
  it("creates, rewrites and removes; a removed brief doesn't come back", async () => {
    const { saveMochi, removeMochi } = await import("../src/mochis.js");
    loadMochis(config);
    const m = saveMochi(config, { name: "Brouillon de Reel", instructions: "Écris la description.", schedule: "weekdays 18:00", color: "#F472B6", outfit: "bow" });
    expect(m).toMatchObject({ id: "brouillon-de-reel", schedule: "weekdays 18:00", color: "#F472B6", outfit: "bow", enabled: false, level: "lire" });
    const again = saveMochi(config, { name: "Brouillon de Reel", instructions: "Autre" });
    expect(again.id).toBe("brouillon-de-reel-2");
    const edited = saveMochi(config, { id: "brouillon-de-reel", name: "Reel", instructions: "Plus court.", schedule: "n'importe quoi" });
    expect(edited).toMatchObject({ id: "brouillon-de-reel", name: "Reel", schedule: "manual", color: "#F472B6", instructions: "Plus court." });
    expect(() => saveMochi(config, { name: " ", instructions: "x" })).toThrow();
    expect(() => saveMochi(config, { id: "nope", name: "x", instructions: "x" })).toThrow();
    expect(removeMochi(config, "brief-du-matin")).toBe(true);
    expect(loadMochis(config).map(x => x.id).sort()).toEqual(["brouillon-de-reel", "brouillon-de-reel-2"].sort());
    expect(fs.readdirSync(path.join(dir, ".state", "mochis-trash"))).toHaveLength(1);
  });
});

describe("mail Mochis", () => {
  it("answers a mail from the memory that relates to it, never on a schedule", async () => {
    const { saveMochi, runMochi, isDue, loadMochi } = await import("../src/mochis.js");
    loadMochis(config);
    const m = saveMochi(config, { name: "Réponses clients", instructions: "", kind: "mail", mail: "vip", enabled: true });
    expect(m).toMatchObject({ kind: "mail", mail: "vip", level: "brouillon", schedule: "manual" });
    expect(m.instructions).toContain("brouillon de réponse");                 // the default answer
    expect(isDue(loadMochi(config, m.id)!, [], at("2026-11-28T09:00:00"))).toBe(false);
    const prompts: string[] = [];
    const r = runMochi(config, m.id, {
      now: at("2026-11-28T10:00:00"),
      llm: p => { prompts.push(p); return "Salut Pratap,\n\nOui, je peux le faire pour [prix]."; },
      mail: { from: "Pratap <p@x.in>", subject: "Charging page", text: "Can you build the page?", account: "Gmail", mailbox: "INBOX", messageId: 42 },
    });
    expect(r).toMatchObject({ status: "ok", trigger: "mail", input: { from: "Pratap <p@x.in>", subject: "Charging page", messageId: 42 } });
    expect((r as { input: Record<string, unknown> }).input.text).toBeUndefined();   // the mail's text is not logged
    expect(prompts[0]).toContain("Objet : Charging page");
    expect(prompts[0]).toContain("Can you build the page?");
    // without a mail it refuses, and nothing is logged or counted against the budget
    const before = readRuns(config, m.id).length;
    expect(() => runMochi(config, m.id, { llm: () => "x" })).toThrow(/mail/);
    expect(readRuns(config, m.id)).toHaveLength(before);
  });
});

describe("Mochi from a pattern", () => {
  it("picks a schedule from how often the task comes back", async () => {
    const { scheduleFor } = await import("../src/mochis.js");
    expect(scheduleFor({ freqJours: 1 })).toBe("daily 08:30");
    expect(scheduleFor({ freqJours: 2.5 })).toBe("weekdays 08:30");
    expect(scheduleFor({ freqJours: 7 })).toBe("manual");
    expect(scheduleFor({ freqJours: null })).toBe("manual");
  });

  it("reads Claude's answer, and refuses an empty one", async () => {
    const { parseFromPatternReply } = await import("../src/mochis.js");
    const ok = parseFromPatternReply('Voici :\n{"name":"Prépa Reel","instructions":"## Ce qui a bougé\\nÉcris le point sur le Reel en cours."}');
    expect(ok?.name).toBe("Prépa Reel");
    expect(ok?.instructions).toContain("## Ce qui a bougé");
    expect(parseFromPatternReply('{"name":"x","instructions":""}')).toBeNull();
    expect(parseFromPatternReply("pas de json")).toBeNull();
  });

  it("asks for a Mochi that can only write", async () => {
    const { buildFromPatternPrompt } = await import("../src/mochis.js");
    const p = buildFromPatternPrompt({ id: "a", nom: "Préparer la release", description: "d", projet: "coucou",
      conversations: [], count: 4, freqJours: 3, histogram: [] }, "MATIERE", "fr");
    expect(p).toContain("Préparer la release");
    expect(p).toContain("MATIERE");
    expect(p).toContain("ne peut RIEN faire d'autre qu'écrire");
  });
});

describe("a Mochi from a sentence, and a dry run", () => {
  it("reads Claude's draft: GitHub wake-ups make a code Mochi, a schedule is built, unknown values fall back", async () => {
    const { parseDraftReply, DRAFT_OUTFITS } = await import("../src/mochis.js");
    const brief = parseDraftReply('Voici :\n{"name":"Point du lundi","where":"memory","wake":"weekly","day":"mon","time":"9:05","outfit":"crown","instructions":"## Ce qui a bougé\\nÉcris le point de la semaine."}');
    expect(brief).toMatchObject({ name: "Point du lundi", kind: "brief", on: "schedule", schedule: "weekly mon 09:05", tools: "read", outfit: "crown" });
    const pr = parseDraftReply('{"name":"Relecteur","where":"memory","wake":"pr-opened","tools":"write","outfit":"cape","instructions":"## Review\\nRelis la PR et liste les risques."}');
    expect(pr).toMatchObject({ kind: "repo", on: "pr-opened", schedule: "manual", tools: "write" });
    expect(DRAFT_OUTFITS).toContain(pr!.outfit);
    expect(pr!.outfit).not.toBe("none");
    const mail = parseDraftReply('{"name":"Réponses","where":"mail","wake":"daily","instructions":"## Brouillon\\nRéponds poliment au mail."}');
    expect(mail).toMatchObject({ kind: "mail", schedule: "manual", on: "schedule" });
    const manualCode = parseDraftReply('{"name":"Ménage","where":"code","wake":"nope","instructions":"## Ménage\\nListe le code mort du dépôt."}');
    expect(manualCode).toMatchObject({ kind: "repo", on: "manual", schedule: "manual" });
    expect(parseDraftReply('{"name":"x","instructions":"court"}')).toBeNull();
    expect(parseDraftReply("pas de json")).toBeNull();
  });

  it("tries a memory Mochi without saving or logging anything", async () => {
    const { tryMochi } = await import("../src/mochis.js");
    const { llm, prompts } = fake("## Résultat\n- essai");
    const r = tryMochi(config, { name: "Essai", instructions: "Écris le point.", schedule: "daily 08:30" }, { llm, now: at("2026-12-03T10:00:00") });
    expect(r).toMatchObject({ status: "ok", output: "## Résultat\n- essai" });
    expect(prompts[0]).toContain("Écris le point.");
    expect(loadMochis(config).map(m => m.id)).toEqual(["brief-du-matin"]);
    const state = path.join(dir, ".state", "mochis");
    expect(fs.existsSync(state) ? fs.readdirSync(state).filter(d => d.startsWith("essai-")) : []).toEqual([]);
  });

  it("tries a code Mochi read-only and refuses a mail Mochi", async () => {
    const { tryMochi } = await import("../src/mochis.js");
    let seen: Mochi | null = null;
    const repoRun = (m: Mochi) => { seen = m; return { summary: "## Compte rendu\nRien à signaler.", proposal: null }; };
    const r = tryMochi(config, { name: "Code", kind: "repo", repo: dir, tools: "write", instructions: "Relis le code." }, { repoRun });
    expect(r.status).toBe("ok");
    expect(seen!.tools).toBe("read");
    expect(() => tryMochi(config, { name: "Mail", kind: "mail", instructions: "x" })).toThrow();
    expect(() => tryMochi(config, { name: "Sans dépôt", kind: "repo", instructions: "Relis." })).toThrow();
  });

  it("lists today's runs for the Day view", () => {
    loadMochis(config);
    const { llm } = fake();
    runMochi(config, "brief-du-matin", { llm, now: new Date() });
    const st = mochiStatuses(config).find(m => m.id === "brief-du-matin")!;
    expect(st.today).toHaveLength(1);
    expect(st.today[0]).toMatchObject({ status: "ok", trigger: "manual" });
  });
});

describe("a Mochi's personality", () => {
  it("keeps its tone, length and language, and writes them into its prompt", async () => {
    const { saveMochi, buildPrompt, withStyle } = await import("../src/mochis.js");
    const m = saveMochi(config, { name: "Point", instructions: "Écris le point.", tone: "dry", length: "short", lang: "en" });
    expect(m).toMatchObject({ tone: "dry", length: "short", lang: "en" });
    const p = buildPrompt(config, m, at("2026-12-01T00:00:00"), at("2026-12-02T00:00:00"));
    expect(p).toContain("Ton : sec et direct");
    expect(p).toContain("Write in English.");
    // an unknown tone is left out; cleared values stay cleared
    const again = saveMochi(config, { id: m.id, name: "Point", instructions: "Écris le point.", tone: "loud", length: "", lang: "" });
    expect(again).toMatchObject({ tone: "", length: "", lang: "" });
    expect(withStyle(again, true)).toBe("Écris le point.");
  });
});

describe("Mochis that follow another, and the team lead", () => {
  it("wakes the Mochis that follow one, with what it wrote, once per chain", async () => {
    const { saveMochi, runMochi, readRuns } = await import("../src/mochis.js");
    saveMochi(config, { name: "Premier", instructions: "Écris A.", enabled: true });
    saveMochi(config, { name: "Second", instructions: "Relis.", on: "after", after: "premier", enabled: true });
    // a loop back to the first one is not followed
    saveMochi(config, { id: "premier", name: "Premier", instructions: "Écris A.", enabled: true });
    const { llm, prompts } = fake("## Fait\n- A");
    const r = runMochi(config, "premier", { llm });
    expect(r.status).toBe("ok");
    expect(readRuns(config, "second").at(-1)).toMatchObject({ status: "ok", trigger: "chain" });
    expect(prompts.at(-1)).toContain("Ce que Premier vient de faire");
    expect(prompts.at(-1)).toContain("## Fait");
    expect(() => saveMochi(config, { name: "Seul", instructions: "x", on: "after", after: "personne" })).toThrow();
  });

  it("plans a mission from the team, and runs it in order with what came before", async () => {
    const { saveMochi, readRuns } = await import("../src/mochis.js");
    const { parseTeamPlan, runTeam, teamMembers } = await import("../src/team.js");
    saveMochi(config, { name: "Notes", instructions: "Écris les notes.", enabled: true });
    saveMochi(config, { name: "Blog", instructions: "Écris l'article.", enabled: true });
    const members = teamMembers(config);
    const plan = parseTeamPlan('{"steps":[{"id":"notes","why":"les notes"},{"id":"inconnu","why":"x"},{"id":"blog","why":"l\'article"},{"id":"notes","why":"encore"}],"note":"ok"}', members);
    expect(plan!.steps.map(s => s.id)).toEqual(["notes", "blog"]);
    const { llm, prompts } = fake("## Résultat\n- fait");
    const steps = runTeam(config, "Prépare la release", ["notes", "blog"], { llm });
    expect(steps.map(s => s.status)).toEqual(["ok", "ok"]);
    expect(prompts[0]).toContain("Prépare la release");
    expect(prompts[1]).toContain("Ce que Notes vient de faire");
    expect(readRuns(config, "blog").at(-1)?.trigger).toBe("team");
  });
});

describe("teams, a Mochi's notebook, and sharing", () => {
  it("keeps its team, and a ready-made Mochi joins its own", async () => {
    const { saveMochi, addPreset, presetTeam } = await import("../src/mochis.js");
    const m = saveMochi(config, { name: "Point", instructions: "Écris le point.", team: "  Release  " });
    expect(m.team).toBe("Release");
    expect(saveMochi(config, { id: m.id, name: "Point", instructions: "Écris le point.", team: "" }).team).toBe("");
    expect(presetTeam("pr-reviewer", true)).toBe("Qualité");
    expect(presetTeam("pr-reviewer", false)).toBe("Quality");
    expect(addPreset(config, "memory-gardener").team).toBe("Mémoire");
  });

  it("writes down what it learns, keeps it out of its result, and reads it again next time", async () => {
    const { saveMochi, runMochi, readNotes, takeNotes } = await import("../src/mochis.js");
    expect(takeNotes("## Fait\n- A\n\n**À retenir :** il préfère les PR courtes")).toEqual({ text: "## Fait\n- A", notes: ["il préfère les PR courtes"] });
    saveMochi(config, { name: "Carnet", instructions: "Écris A.", learns: true });
    const { llm, prompts } = fake("## Fait\n- A\n\nÀ retenir : les tests sont dans tests/");
    const r = runMochi(config, "carnet", { llm });
    expect(r.output).toBe("## Fait\n- A");
    expect(readNotes(config, "carnet")).toEqual(["les tests sont dans tests/"]);
    expect(prompts[0]).toContain("(rien encore)");
    runMochi(config, "carnet", { llm, now: new Date(Date.now() + 3_600_000) });
    expect(prompts[1]).toContain("- les tests sont dans tests/");
    // the same line twice is kept once
    expect(readNotes(config, "carnet")).toHaveLength(1);
  });

  it("exports Mochis without what is machine-specific, and imports them off with their links", async () => {
    const { saveMochi, loadMochi } = await import("../src/mochis.js");
    const { exportMochis, importShared, parseShared, rawURL } = await import("../src/share.js");
    saveMochi(config, { name: "Notes", instructions: "Écris les notes.", enabled: true, team: "Release", access: "api" });
    saveMochi(config, { name: "Blog", instructions: "Écris l'article.", on: "after", after: "notes", enabled: true });
    const f = exportMochis(config, ["notes", "blog"]);
    const text = JSON.stringify(f);
    expect(text).not.toContain("api");
    expect(text).not.toContain(dir);
    const back = parseShared(text);
    const added = importShared(config, back);
    expect(added).toEqual(["notes-2", "blog-2"]);
    expect(loadMochi(config, "blog-2")).toMatchObject({ on: "after", after: "notes-2", enabled: false });
    expect(loadMochi(config, "notes-2")).toMatchObject({ team: "Release", enabled: false, access: "subscription" });
    // a code Mochi needs the repository it will work on
    expect(() => importShared(config, { ...back, mochis: [{ ...back.mochis[0]!, kind: "repo" }] })).toThrow();
    expect(() => parseShared('{"format":"other"}')).toThrow();
    expect(rawURL("https://github.com/a/b/blob/main/team.mochis.json")).toBe("https://raw.githubusercontent.com/a/b/main/team.mochis.json");
    expect(() => rawURL("http://example.com/x")).toThrow();
  });
});

describe("a Mochi's tools", () => {
  it("reads what Coucou wrote of the services it was given, and nothing else", async () => {
    const { saveMochi, runMochi, servicesContext, loadMochi } = await import("../src/mochis.js");
    const file = path.join(dir, "services.json");
    process.env.COUCOU_MOCHI_SERVICES = file;
    try {
      fs.writeFileSync(file, JSON.stringify({ updatedAt: new Date().toISOString(), services: { stripe: "Balance 1 240 EUR", mail: "secret mail" } }));
      const m = saveMochi(config, { name: "Compta", instructions: "Fais le point.", services: ["stripe", "bogus"] });
      expect(loadMochi(config, m.id)!.services).toEqual(["stripe"]);
      const ctx = servicesContext(config, loadMochi(config, m.id)!);
      expect(ctx).toContain("## Stripe\nBalance 1 240 EUR");
      expect(ctx).not.toContain("secret mail");
      const { llm, prompts } = fake();
      runMochi(config, m.id, { llm });
      expect(prompts[0]).toContain("Balance 1 240 EUR");
      // a file older than a day is not read
      fs.writeFileSync(file, JSON.stringify({ updatedAt: "2020-01-01T00:00:00Z", services: { stripe: "old" } }));
      expect(servicesContext(config, loadMochi(config, m.id)!)).not.toContain("old");
    } finally {
      delete process.env.COUCOU_MOCHI_SERVICES;
    }
  });

  it("keeps Instagram, X and YouTube, which some Coucou builds write, across a brain update", async () => {
    const { saveMochi, servicesContext, loadMochi } = await import("../src/mochis.js");
    const file = path.join(dir, "services.json");
    process.env.COUCOU_MOCHI_SERVICES = file;
    try {
      fs.writeFileSync(file, JSON.stringify({ updatedAt: new Date().toISOString(), services: { instagram: "Hier : 6 posts", x: "8 posts", youtube: "8 Shorts" } }));
      const m = saveMochi(config, { name: "Veille", instructions: "Fais le point des réseaux.", services: ["instagram", "x", "youtube"] });
      expect(loadMochi(config, m.id)!.services).toEqual(["instagram", "x", "youtube"]);
      const ctx = servicesContext(config, loadMochi(config, m.id)!);
      expect(ctx).toContain("## Instagram\nHier : 6 posts");
      expect(ctx).toContain("## YouTube\n8 Shorts");
    } finally {
      delete process.env.COUCOU_MOCHI_SERVICES;
    }
  });
});

describe("talking to a Mochi: another time, a pause, its channels", () => {
  it("changes its time, keeps its days, and a clicked Mochi starts every day", async () => {
    const { saveMochi, setMochiTime } = await import("../src/mochis.js");
    saveMochi(config, { name: "Point", instructions: "x", schedule: "weekdays 08:30" });
    expect(setMochiTime(config, "point", "2:05").schedule).toBe("weekdays 02:05");
    saveMochi(config, { name: "Clic", instructions: "x", schedule: "manual", on: "manual" });
    expect(setMochiTime(config, "clic", "07:00")).toMatchObject({ schedule: "daily 07:00", on: "schedule" });
    expect(() => setMochiTime(config, "point", "25:00")).toThrow();
  });

  it("sleeps until a date: not due, nothing on its own, a click still runs it", async () => {
    const { saveMochi, snoozeMochi, isDue, runMochi, loadMochi } = await import("../src/mochis.js");
    saveMochi(config, { name: "Point", instructions: "x", schedule: "daily 08:30", enabled: true });
    const until = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const m = snoozeMochi(config, "point", until);
    expect(m.pausedUntil).toBe(until);
    expect(isDue(m, [], new Date(Date.now() + 86_400_000))).toBe(false);
    const { llm } = fake();
    expect(runMochi(config, "point", { llm, trigger: "schedule" }).status).toBe("skipped");
    expect(runMochi(config, "point", { llm }).status).toBe("ok");
    expect(snoozeMochi(config, "point", "").pausedUntil).toBeUndefined();
    expect(loadMochi(config, "point")!.enabled).toBe(true);
  });

  it("goes quiet on a channel and back", async () => {
    const { saveMochi, setQuiet } = await import("../src/mochis.js");
    saveMochi(config, { name: "Point", instructions: "x" });
    expect(setQuiet(config, "point", "telegram", true).quiet).toEqual(["telegram"]);
    expect(setQuiet(config, "point", "notch", true).quiet).toEqual(["telegram", "notch"]);
    expect(setQuiet(config, "point", "telegram", false).quiet).toEqual(["notch"]);
    expect(() => setQuiet(config, "point", "fax", true)).toThrow();
  });
});

describe("PR Triage", () => {
  it("sorts the new PRs first then the backlog, reads the model's JSON, and proposes closing only what it saw", async () => {
    const { pickBatch, parseTriage, buildTriagePrompt } = await import("../src/triage.js");
    const now = new Date("2026-12-03T10:00:00Z");
    const pr = (n: number, created: string) => ({ number: n, title: `PR ${n}`, createdAt: created, isDraft: false, additions: 1, deletions: 0, changedFiles: 1 });
    const queue = [pr(10, "2026-11-01T00:00:00Z"), pr(11, "2026-11-02T00:00:00Z"), pr(50, "2026-12-02T00:00:00Z"), pr(51, "2026-12-03T00:00:00Z")];
    expect(pickBatch(queue, [10], now, 3).map(p => p.number)).toEqual([51, 50, 11]);
    const { pickWeek } = await import("../src/triage.js");
    // weekly: every PR of the 7 days before, oldest first, sorted before or not
    expect(pickWeek(queue, now).map(p => p.number)).toEqual(queue.filter(p => now.getTime() - Date.parse(p.createdAt) < 7 * 86_400_000).map(p => p.number).sort((a, b) => a - b));
    const prompt = buildTriagePrompt({ queue, batch: queue.slice(0, 2), rules: "Never rename a pill ID.", instructions: "Trie.", fr: true, now });
    expect(prompt).toContain("Never rename a pill ID.");
    expect(prompt).toContain("#51 PR 51");
    const parsed = parseTriage('```json\n{"items":[{"number":11,"box":"ready","score":9,"why":"petit fix"},{"number":10,"box":"duplicate","score":2,"why":"doublon de #11"},{"number":99,"box":"ready","score":10}],"notes":["beaucoup de Windows"],"close":[{"number":10,"comment":"Duplicate of #11, thanks a lot!"},{"number":99,"comment":"not in the batch at all"},{"number":11,"comment":"short"}]}\n```', new Set([10, 11]));
    expect(parsed!.items.map(x => x.number)).toEqual([11, 10]);
    expect(parsed!.close).toEqual([{ number: 10, comment: "Duplicate of #11, thanks a lot!" }]);
    const { triageReport } = await import("../src/triage.js");
    const report = triageReport(parsed!.items, parsed!.notes, new Map([[10, "PR 10"], [11, "PR 11"]]), true, true);
    expect(report).toContain("## Les meilleures\n- #11 PR 11 — petit fix");
    expect(report).toContain("## Doublons et hors règles\n- #10 PR 10 — doublon de #11");
    expect(report).toContain("## À noter\n- beaucoup de Windows");
    expect(parseTriage("no json", new Set([1]))).toBeNull();
  });

  it("reads the queue light, then each PR of the batch, and tries a 502 again", async () => {
    const { addPreset, loadMochi } = await import("../src/mochis.js");
    const { triageRun } = await import("../src/triage.js");
    const m = addPreset(config, "pr-triage", { repo: dir });
    let lists = 0;
    const sh = (_c: string, args: string[]) => {
      const a = args.join(" ");
      const ok = (o: unknown) => ({ status: 0, stdout: JSON.stringify(o), stderr: "" });
      if (a.startsWith("pr list")) {
        if (a.includes("body")) return { status: 1, stdout: "", stderr: "HTTP 502: 502 Bad Gateway" };
        if (++lists === 1) return { status: 1, stdout: "", stderr: "HTTP 502: 502 Bad Gateway (https://api.github.com/graphql)" };
        return ok([{ number: 5, title: "Fix", createdAt: new Date().toISOString(), isDraft: false, additions: 3, deletions: 1, changedFiles: 1 }]);
      }
      if (a.startsWith("pr view")) return ok({ body: "Fixes the crash", mergeable: "CONFLICTING", files: [{ path: "gone.swift" }] });
      return { status: 0, stdout: "", stderr: "" };
    };
    let prompt = "";
    const r = triageRun(config, loadMochi(config, m.id)!, (p) => { prompt = p; return '{"items":[{"number":5,"box":"fix","score":4,"why":"en conflit"}],"close":[]}'; }, { sh });
    expect(lists).toBe(2);
    expect(prompt).toContain("Fixes the crash");
    expect(prompt).toContain("conflicts with the default branch");
    expect(prompt).toContain("gone.swift");
    expect(r.output).toContain("#5");
  });

  it("sorts by lots of 40, and a lot that fails comes back next time", async () => {
    const { addPreset, loadMochi } = await import("../src/mochis.js");
    const { triageRun, readTriaged } = await import("../src/triage.js");
    const m = addPreset(config, "pr-triage", { repo: dir });
    const prs = Array.from({ length: 90 }, (_, i) => ({ number: i + 1, title: `PR ${i + 1}`, createdAt: "2026-10-01T00:00:00Z", isDraft: false, additions: 1, deletions: 0, changedFiles: 1 }));
    const sh = (_c: string, args: string[]) => ({ status: 0, stdout: JSON.stringify(args[0] === "pr" && args[1] === "list" ? prs : { body: "" }), stderr: "" });
    let calls = 0;
    const llm = (p: string) => {
      calls++;
      if (calls === 2) throw new Error("claude : spawnSync claude ETIMEDOUT");
      const nums = [...p.matchAll(/^#(\d+) · /gm)].map(x => Number(x[1]));
      return JSON.stringify({ items: nums.map(n => ({ number: n, box: "wait", score: 5 })), close: [] });
    };
    const daily = { ...loadMochi(config, m.id)!, schedule: "daily 07:30" };
    const r = triageRun(config, daily, llm, { sh });
    expect(calls).toBe(2);
    expect(readTriaged(config, m.id).length).toBe(40);
    expect(r.output).toContain("40 PR pas triées cette fois");
  });

  it("runs as a ready-made Mochi on its schedule and never closes on its own", async () => {
    const { addPreset, loadMochi, isDue } = await import("../src/mochis.js");
    const m = addPreset(config, "pr-triage", { repo: dir });
    expect(m).toMatchObject({ on: "pr-queue", schedule: "weekly mon 07:30", team: "Qualité", kind: "repo" });
    const on = { ...loadMochi(config, m.id)!, enabled: true };
    expect(isDue(on, [], new Date("2026-11-30T08:00:00"))).toBe(true);
  });
});

describe("a Mochi's stats", () => {
  it("counts what was applied, asks GitHub once whether a PR was merged, and estimates the time saved", async () => {
    const { saveMochi, appendRun, mochiStats } = await import("../src/mochis.js");
    const { setProposalState } = await import("../src/agents.js");
    const m = saveMochi(config, { name: "Rev", kind: "repo", repo: dir, on: "pr-opened", instructions: "x" });
    const t1 = new Date(Date.now() - 3_600_000).toISOString(), t2 = new Date().toISOString();
    appendRun(config, m.id, { t: t1, trigger: "github", status: "ok", ms: 1, proposal: { type: "pr", branch: "b", base: "main", title: "T", body: "B" } });
    appendRun(config, m.id, { t: t2, trigger: "github", status: "ok", ms: 1, proposal: { type: "review", pr: 3, body: "ok" } });
    setProposalState(config, m.id, t1, { state: "applied", url: "https://github.com/o/r/pull/9" });
    setProposalState(config, m.id, t2, { state: "applied" });
    let asked = 0;
    const sh = () => { asked++; return { status: 0, stdout: JSON.stringify({ state: "MERGED" }), stderr: "" }; };
    expect(mochiStats(config, m.id, 30, new Date(), sh)).toMatchObject({ prsOpened: 1, prsMerged: 1, reviews: 1, savedMinutes: 65 });
    mochiStats(config, m.id, 30, new Date(), sh);
    expect(asked).toBeLessThanOrEqual(2);
  });
});

describe("team leads", () => {
  const sh = (prs: number[]) => (cmd: string, args: string[]) => {
    const a = args.join(" ");
    const ok = (o: unknown) => ({ status: 0, stdout: JSON.stringify(o), stderr: "" });
    if (a.startsWith("pr list")) return ok(prs.map(n => ({ number: n, title: `PR ${n}`, author: { login: "dev" }, createdAt: "2026-12-01T10:00:00Z" })));
    if (a.startsWith("issue list")) return ok([{ number: 7, title: "Bug", createdAt: "2026-12-01T10:00:00Z" }]);
    if (a.startsWith("run list")) return ok([{ conclusion: "success", status: "completed", workflowName: "CI", createdAt: "2026-12-02T10:00:00Z" }]);
    if (a.startsWith("pr view")) return ok({ number: Number(args[2]), title: "PR", body: "b", url: "u", headRefOid: "abc", state: "OPEN" });
    if (a.startsWith("repo view")) return ok({ defaultBranchRef: { name: "main" } });
    return { status: 0, stdout: "", stderr: "" };
  };

  it("keeps a Mochi's time when it is paused or moved to a team", async () => {
    const { saveMochi, snoozeMochi, setTeam } = await import("../src/mochis.js");
    const m = saveMochi(config, { name: "Matin", instructions: "x", schedule: "daily 07:30" });
    snoozeMochi(config, m.id, "2099-01-01T00:00:00Z");
    setTeam(config, "Coucou", { add: [m.id] });
    expect(loadMochi(config, m.id)).toMatchObject({ schedule: "daily 07:30", team: "Coucou" });
  });

  it("puts Mochis in a team, renames it, and a lead without a team is turned off", async () => {
    const { saveMochi, setTeam, addPreset, setEnabled } = await import("../src/mochis.js");
    saveMochi(config, { name: "A", instructions: "x", team: "Code" });
    saveMochi(config, { name: "B", instructions: "x", team: "Code" });
    saveMochi(config, { name: "C", instructions: "x" });
    const lead = addPreset(config, "team-lead", { team: "Code" });
    expect(lead).toMatchObject({ lead: true, team: "Code", enabled: false, schedule: "weekdays 08:00" });
    expect(() => addPreset(config, "team-lead", { team: "Code" })).toThrow();
    expect(setTeam(config, "Coucou", { ids: ["a", "c"], was: "Code" }).members.sort()).toEqual(["a", "c", lead.id].sort());
    expect(loadMochi(config, "b")!.team).toBe("");
    setEnabled(config, lead.id, true);
    setTeam(config, "", { ids: [], was: "Coucou" });
    expect(loadMochi(config, lead.id)).toMatchObject({ team: "", enabled: false });
    const { presetList } = await import("../src/mochis.js");
    expect(presetList(config).some(p => p.id === "team-lead")).toBe(false);
  });

  it("looks at its team, sends the Mochis that can go with a precise ask, and writes one report", async () => {
    const { saveMochi, addPreset, readRuns } = await import("../src/mochis.js");
    const { leadRun } = await import("../src/lead.js");
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "repo"));
    saveMochi(config, { name: "Notes", instructions: "Écris les notes.", team: "Coucou", enabled: true });
    saveMochi(config, { name: "Reviewer", kind: "repo", repo, on: "pr-opened", instructions: "Relis.", team: "Coucou", enabled: true, level: "demander" });
    saveMochi(config, { name: "Dort", instructions: "x", team: "Coucou", enabled: false });
    saveMochi(config, { name: "Ailleurs", instructions: "x", team: "Site", enabled: true });
    const lead = addPreset(config, "team-lead", { team: "Coucou" });
    const { appendRun } = await import("../src/mochis.js");
    appendRun(config, "dort", { t: new Date().toISOString(), trigger: "schedule", status: "error", ms: 0, error: "GitHub HTTP 502" });
    let leadPrompt = "";
    const llm = (p: string) => {
      leadPrompt = p;
      return JSON.stringify({ summary: "Calme.", for_you: ["Décide pour #12"], orders: [
        { id: "reviewer", ask: "Relis la PR 12.", pr: 12 }, { id: "notes", ask: "Résume la semaine." },
        { id: "dort", ask: "x" }, { id: "ailleurs", ask: "x" }, { id: "reviewer", ask: "encore" },
      ] });
    };
    const asks: string[] = [];
    const memberLlm = (p: string) => { asks.push(p); return "## Fait\n- la semaine"; };
    const items: number[] = [];
    const repoRun = (_m: Mochi, item: { number?: number }) => { items.push(item.number ?? 0); return { summary: "Review écrite.", proposal: { type: "review" as const, pr: 12, body: "ok" } }; };
    const r = leadRun(config, loadMochi(config, lead.id)!, llm, { sh: sh([12, 13]), memberLlm, repoRun });
    expect(leadPrompt).toContain("#12 PR 12");
    expect(leadPrompt).toContain("CAN'T BE SENT (éteint)");
    expect(leadPrompt).not.toContain("Ailleurs");
    expect(r.sent.sort()).toEqual(["notes", "reviewer"]);
    expect(items).toEqual([12]);
    expect(asks[0]).toContain("Ta mission, de la part de Chef d'équipe · Coucou");
    expect(asks[0]).toContain("Résume la semaine.");
    expect(r.output).toContain("## Envoyés (2)");
    expect(r.output).toContain("review prête, attend ton clic");
    expect(r.output).toContain("Décide pour #12");
    expect(r.output).toContain("Reviewer : 1 en attente de ton clic");
    expect(r.output).toContain("Éteints, je ne peux pas les envoyer : Dort.");
    expect(r.output).toContain("## Ce qui a coincé\n- Dort : GitHub HTTP 502");
    expect(readRuns(config, "reviewer").at(-1)?.trigger).toBe("team");
  });

  it("reads hundreds of PRs light, tries again after a timeout, and keeps the rest when the PRs can't be read", async () => {
    const { saveMochi, addPreset } = await import("../src/mochis.js");
    const { leadRun } = await import("../src/lead.js");
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "repo"));
    saveMochi(config, { name: "Reviewer", kind: "repo", repo, on: "pr-opened", instructions: "Relis.", team: "Coucou", enabled: true, level: "demander" });
    const lead = addPreset(config, "team-lead", { team: "Coucou" });
    const prompts: string[] = [];
    const llm = (p: string) => { prompts.push(p); return JSON.stringify({ summary: "Calme.", for_you: [], orders: [] }); };
    const timedOut = { status: null, stdout: "", stderr: "spawnSync gh ETIMEDOUT" };
    const calls: string[] = [];
    // The PR list times out once, then answers; the reviews are a second, small ask.
    let first = true;
    const slow = (cmd: string, args: string[]) => {
      const a = args.join(" ");
      calls.push(a);
      if (a.startsWith("pr list") && a.includes("reviewDecision")) {
        return { status: 0, stdout: JSON.stringify([{ number: 400, reviewDecision: "APPROVED" }]), stderr: "" };
      }
      if (a.startsWith("pr list") && first) { first = false; return timedOut; }
      return sh(Array.from({ length: 367 }, (_, i) => i + 34))(cmd, args);
    };
    leadRun(config, loadMochi(config, lead.id)!, llm, { sh: slow, memberLlm: () => "", repoRun: () => ({ summary: "" }) });
    expect(prompts[0]).toContain("367 open PRs");
    expect(prompts[0]).toContain("#400 PR 400 · dev");
    expect(prompts[0]).toContain("approved");
    expect(calls.filter(c => c.startsWith("pr list") && c.includes("--limit 1000"))).toHaveLength(2);
    expect(calls.some(c => c.includes("--limit 300") && c.includes("reviewDecision"))).toBe(false);
    // The PR list never answers: the CI and the issues still reach the lead, with a note.
    const down = (cmd: string, args: string[]) => args[0] === "pr" ? timedOut : sh([])(cmd, args);
    leadRun(config, loadMochi(config, lead.id)!, llm, { sh: down, memberLlm: () => "", repoRun: () => ({ summary: "" }) });
    expect(prompts[1]).not.toContain("GitHub could not be read");
    expect(prompts[1]).toContain("Not read this time (GitHub too slow): PRs");
    expect(prompts[1]).toContain("CI on the default branch: CI: success");
    expect(prompts[1]).toContain("#7 Bug");
  });

  it("a Mac that wakes after the team's times runs the team first, then its lead", async () => {
    const { saveMochi, addPreset, setEnabled, runDue } = await import("../src/mochis.js");
    // "zulu" sorts after the lead's file: without the order, the lead would go first
    saveMochi(config, { name: "Zulu", instructions: "Relève les chiffres.", schedule: "daily 07:15", team: "Veille", enabled: true });
    const lead = addPreset(config, "team-lead", { team: "Veille" });
    setEnabled(config, lead.id, true);
    const prompts: string[] = [];
    const llm = (p: string) => {
      prompts.push(p);
      // the first to run writes the numbers; the second, the lead, answers its plan
      return prompts.length === 1 ? "## Chiffres\n- RAPPORT-DU-JOUR" : JSON.stringify({ summary: "Calme.", for_you: [], orders: [] });
    };
    // 12:50 on a Friday: the member's 07:15 and the lead's time have both passed
    const ran = runDue(config, { llm, now: new Date(2026, 11, 25, 12, 50) });
    expect(ran.filter(r => r.status === "ok")).toHaveLength(2);
    expect(prompts[0]).toContain("Relève les chiffres.");
    expect(prompts[1]).toContain("RAPPORT-DU-JOUR");
  });

  it("a lead takes its team's colour, and turned on wakes its team", async () => {
    const { saveMochi, addPreset, setTeam, enableTeamOf, setEnabled } = await import("../src/mochis.js");
    saveMochi(config, { name: "A", instructions: "x", team: "Site" });
    saveMochi(config, { name: "B", instructions: "x", team: "Autre" });
    const lead = addPreset(config, "team-lead", { team: "Site", color: "#3B9EFF" });
    expect(lead.color).toBe("#3B9EFF");
    setTeam(config, "Site", { add: [], color: "#34D399" });
    expect(loadMochi(config, lead.id)!.color).toBe("#34D399");
    setEnabled(config, lead.id, true);
    expect(enableTeamOf(config, lead.id)).toEqual(["a"]);
    expect(loadMochi(config, "a")!.enabled).toBe(true);
    expect(loadMochi(config, "b")!.enabled).toBe(false);
  });

  it("a mission for one team uses only that team's Mochis", async () => {
    const { saveMochi, addPreset } = await import("../src/mochis.js");
    const { teamMembers } = await import("../src/team.js");
    saveMochi(config, { name: "A", instructions: "x", team: "Coucou" });
    saveMochi(config, { name: "B", instructions: "x", team: "Site" });
    addPreset(config, "team-lead", { team: "Coucou" });
    expect(teamMembers(config, "Coucou").map(m => m.id)).toEqual(["a"]);
  });
});
