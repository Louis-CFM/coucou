// Memory in the Coucou window: search everything you did with your AIs, the topics and
// errors that come back, which memories your agents use, and where the memory comes from
// and goes to (the AIs it is plugged into). Port of FlowHubMemory.swift and
// FlowHubMemoryUsage.swift; brain does the work (`brain … --json`).

import { h, clear } from "../../views/dom";
import { t } from "../../i18n/i18n";
import { Bridge } from "../../core/bridge";
import {
  Brain, sourceColor, sourceName,
  type ConnectPlan, type ConnectResult, type ConnectTarget, type ConversationDetail, type MemoryStatus,
  type Recurrences, type SearchResponse, type SearchResult, type Suggestions, type UsageItem, type UsageReport,
} from "../../core/brain";
import type { HubContext } from "../shell";
import { emptyState } from "../hero";
import { button, card, divider, icon, iconButton, label, row, segmented, select, toggle } from "../ui";
import { errorCard, loading, shortDate, withBrain } from "./brain-setup";

const PAGE_SIZE = 20;

/** "Summing up 3 of 20 conversations…" with a Stop button; it follows the run until it ends. */
function digestRow(done: number, total: number, redraw: () => void): HTMLElement {
  const line = () => t("Summing up {0} of {1} conversations…", { 0: Math.min(done + 1, total), 1: total });
  const stop = button(t("Stop"), async () => {
    stop.disabled = true;
    try { await Brain.stopDigest(); } catch { /* the next status says it */ }
    redraw();
  }, "danger", true);
  const el = row(line(), "", stop);
  const follow = window.setInterval(async () => {
    if (!el.isConnected) { window.clearInterval(follow); return; }
    try {
      const s = await Brain.json<MemoryStatus>(["status", "--json"]);
      if (!s.digest?.running) { window.clearInterval(follow); redraw(); return; }
      done = s.digest.done;
      total = s.digest.total;
      const title = el.querySelector(".title");
      if (title) title.textContent = line();
    } catch { /* try again */ }
  }, 5000);
  return el;
}

// ── Search ───────────────────────────────────────────────────────────────────

const SOURCES: [string, () => string][] = [
  ["", () => t("All")],
  ["claude", () => "Claude.ai"],
  ["code", () => "Claude Code"],
  ["codex", () => "Codex"],
  ["gemini", () => "Gemini CLI"],
  ["qwen", () => "Qwen Code"],
  ["chatgpt", () => "ChatGPT"],
  ["deepseek", () => "DeepSeek"],
];

let lastQuery = "";
let lastSource = "";

export async function memorySearchPage(page: HTMLElement, ctx: HubContext) {
  page.append(ctx.hero("memorySearch", t("Search"), t("Search everything you did with your agents")));
  if (!(await withBrain(page, () => ctx.navigate("memorySearch")))) return;

  const field = h("input", { class: "hub-input brain-search-field", placeholder: t("Search all your conversations and memories…") }) as HTMLInputElement;
  field.value = lastQuery;
  const sourcePick = select(SOURCES.map(([id, name]) => [id, name()] as [string, string]), lastSource, (v) => {
    lastSource = v;
    void run(0);
  });
  const bar = h("div", { class: "brain-search-bar" }, icon("search"), field, sourcePick);
  const list = h("div", { class: "brain-results" });
  const detail = h("div", { class: "brain-detail-pane" });
  page.append(bar, h("div", { class: "brain-split" }, list, detail));

  let token = 0;
  let timer: number | null = null;
  let shown: SearchResult[] = [];

  const resultRow = (r: SearchResult) => {
    const el = h("button", { class: "brain-result", onclick: () => void open(r, el) },
      h("div", { class: "brain-result-head" },
        h("span", { class: "brain-source", style: `--c:${sourceColor(r.source)}`, text: sourceName(r.source) }),
        h("span", { class: "brain-result-title", text: r.titre || "—" }),
        h("span", { class: "brain-date", text: shortDate(r.date) })),
      r.extrait ? h("div", { class: "brain-excerpt", text: r.extrait }) : null,
      r.projet ? h("div", { class: "brain-project", text: r.projet }) : null);
    return el;
  };

  const suggestions = async () => {
    const mine = ++token;
    clear(list);
    list.append(loading());
    let s: Suggestions;
    try {
      s = await Brain.json<Suggestions>(["suggest", "--json"]);
    } catch (err) {
      if (mine !== token) return;
      clear(list);
      list.append(errorCard((err as Error).message, () => void suggestions()));
      return;
    }
    if (mine !== token) return;
    clear(list);
    if (s.searches.length) {
      list.append(label(t("Try searching")), h("div", { class: "hub-chips" },
        ...s.searches.map((q) => h("button", { class: "hub-chip", text: q, onclick: () => { field.value = q; void run(0); } }))));
    }
    if (s.recent.length) {
      list.append(label(t("Recent conversations")));
      shown = s.recent;
      for (const r of s.recent) list.append(resultRow(r));
    }
    if (!s.searches.length && !s.recent.length) list.append(emptyState(t("No results")));
  };

  const run = async (offset: number) => {
    const q = field.value.trim();
    lastQuery = q;
    if (q.length < 3) {
      void suggestions();
      return;
    }
    const mine = ++token;
    if (offset === 0) {
      clear(list);
      list.append(loading(t("Searching…")));
    }
    const args = ["search", q, "--json", "--limit", String(PAGE_SIZE), "--offset", String(offset)];
    if (lastSource) args.push("--source", lastSource);
    let r: SearchResponse;
    try {
      r = await Brain.json<SearchResponse>(args);
    } catch (err) {
      if (mine !== token) return;
      clear(list);
      list.append(errorCard((err as Error).message, () => void run(0)));
      return;
    }
    if (mine !== token) return;
    if (offset === 0) {
      clear(list);
      shown = [];
    } else {
      list.querySelector(".brain-more")?.remove();
    }
    if (r.error === "index_missing") {
      list.append(emptyState(t("Index missing")));
      return;
    }
    if (!r.results.length && offset === 0) {
      list.append(emptyState(t("No results")));
      return;
    }
    shown.push(...r.results);
    for (const res of r.results) list.append(resultRow(res));
    if (r.total > shown.length) {
      const more = button(t("See more"), () => void run(shown.length), "", true);
      more.classList.add("brain-more");
      list.append(more);
    }
  };

  let opened = 0;
  const open = async (r: SearchResult, el: HTMLElement) => {
    for (const other of list.querySelectorAll(".brain-result.on")) other.classList.remove("on");
    el.classList.add("on");
    const mine = ++opened;
    clear(detail);
    detail.classList.add("open");
    detail.append(loading(t("Loading…")));
    let d: ConversationDetail;
    try {
      d = await Brain.json<ConversationDetail>(["show", r.id, "--json"]);
    } catch (err) {
      if (mine !== opened) return;
      clear(detail);
      detail.append(errorCard((err as Error).message, () => void open(r, el)));
      return;
    }
    if (mine !== opened) return;
    clear(detail);
    detail.append(conversation(d, () => {
      detail.classList.remove("open");
      el.classList.remove("on");
      clear(detail);
    }));
  };

  field.addEventListener("input", () => {
    if (timer) window.clearTimeout(timer);
    timer = window.setTimeout(() => void run(0), 280);
  });
  field.addEventListener("keydown", (e) => {
    if (e.key === "Enter") void run(0);
  });
  void run(0);
  window.setTimeout(() => field.focus(), 50);
}

function conversation(d: ConversationDetail, close: () => void): HTMLElement {
  const actions = h("div", { class: "brain-actions" });
  if (d.lien && /^https:\/\//.test(d.lien)) {
    actions.append(button(d.source === "claude" ? t("Open on Claude.ai") : t("Open"), () => void Bridge.openUrl(d.lien), "", true));
    actions.append(button(t("Copy link"), () => void navigator.clipboard.writeText(d.lien), "", true));
  } else if (d.source === "code") {
    const resume = button(t("Resume session"), () => {
      void navigator.clipboard.writeText(`claude --resume ${d.id}`);
      resume.textContent = t("Copied!");
    }, "", true);
    actions.append(resume);
  }
  const el = h("div", { class: "brain-conv" },
    h("div", { class: "brain-conv-head" },
      h("div", {},
        h("div", { class: "brain-conv-title", text: d.titre || "—" }),
        h("div", { class: "hub-note", text: [sourceName(d.source), shortDate(d.date), d.projet].filter(Boolean).join(" · ") })),
      iconButton("x", t("Close"), close)),
    actions);
  if (d.elements?.length) {
    el.append(label(t("Retained elements")));
    for (const e of d.elements) el.append(h("div", { class: "brain-element", text: e.texte }));
  }
  const MAX = 40;
  for (const m of d.messages.slice(0, MAX)) {
    el.append(h("div", { class: m.role === "human" || m.role === "user" ? "brain-msg you" : "brain-msg" }, h("div", { text: m.text.slice(0, 4000) })));
  }
  if (d.messages.length > MAX) el.append(h("div", { class: "hub-note", text: t("+ {0} more messages…", { 0: d.messages.length - MAX }) }));
  return el;
}

// ── Patterns ─────────────────────────────────────────────────────────────────

export async function memoryRecurrencesPage(page: HTMLElement, ctx: HubContext) {
  page.append(ctx.hero("memoryRecurrences", t("Patterns"), t("The topics and errors that keep coming back, and what Claude created for you.")));
  if (!(await withBrain(page, () => ctx.navigate("memoryRecurrences")))) return;
  const body = h("div", {}, loading());
  page.append(body);
  let r: Recurrences;
  try {
    r = await Brain.json<Recurrences>(["recurrences", "--json"]);
  } catch (err) {
    clear(body);
    body.append(errorCard((err as Error).message, () => ctx.navigate("memoryRecurrences")));
    return;
  }
  clear(body);

  if (r.artifacts.length) {
    body.append(label(t("What Claude created")), h("div", { class: "brain-tiles" },
      ...r.artifacts.map((a) => h("div", { class: "brain-tile" },
        h("div", { class: "brain-tile-value", text: String(a.count) }),
        h("div", { class: "hub-note", text: a.kind })))));
  }

  body.append(label(t("Recurring topics")));
  if (!r.groupes.length) {
    body.append(card(h("div", { class: "hub-note", text: t("Nothing comes back yet. Topics show up here once you talk about them several times.") })));
  } else {
    const max = Math.max(...r.groupes.map((g) => g.count), 1);
    body.append(card(...r.groupes.slice(0, 20).map((g) => h("div", { class: "brain-topic" },
      h("div", { class: "brain-topic-title", text: g.titre }),
      sparkline(g.histogram),
      h("div", { class: "brain-topic-count" },
        h("span", { text: t("{0} times", { 0: g.count }) }),
        g.freqJours !== null ? h("span", { class: "hub-note", text: ` ${t("· every %.1f d").replace("%.1f", g.freqJours.toFixed(1))}` }) : null),
      h("div", { class: "brain-topic-bar", style: `--w:${Math.round((g.count / max) * 100)}%` })))));
  }

  body.append(label(t("Same errors")));
  if (!r.erreurs.length) {
    body.append(card(h("div", { class: "hub-note", text: t("No repeated error yet. It shows up here once the same problem happens twice.") })));
  } else {
    body.append(card(...r.erreurs.slice(0, 20).map((e) => row(e.texte, `${t("{0} times", { 0: e.count })} · ${shortDate(e.derniereDate)}`,
      h("span", { class: "brain-status", text: e.statut })))));
  }
}

function sparkline(values: number[]): HTMLElement {
  const max = Math.max(...values, 1);
  return h("div", { class: "brain-spark" }, ...values.slice(-24).map((v) => h("span", { style: `--h:${Math.round((v / max) * 100)}%` })));
}

// ── Usage ────────────────────────────────────────────────────────────────────

type Period = "week" | "month" | "year" | "all";

export async function memoryUsagePage(page: HTMLElement, ctx: HubContext) {
  page.append(ctx.hero("memoryUsage", t("Usage"), t("Which memories your agents actually use. Counted on your PC only.")));
  if (!(await withBrain(page, () => ctx.navigate("memoryUsage")))) return;
  const body = h("div", {}, loading());
  page.append(body);
  let r: UsageReport;
  try {
    r = await Brain.json<UsageReport>(["usage", "--json"]);
  } catch (err) {
    clear(body);
    body.append(errorCard((err as Error).message, () => ctx.navigate("memoryUsage")));
    return;
  }
  clear(body);
  if (!r.used && !r.uses30) {
    body.append(emptyState(t("No agent has used your memory yet. This page fills up as Claude Code works with it.")));
    return;
  }

  const stat = (value: string, title: string, note: string) =>
    h("div", { class: "brain-tile" },
      h("div", { class: "brain-tile-value", text: value }),
      h("div", { class: "brain-tile-title", text: title }),
      h("div", { class: "hub-note", text: note }));
  body.append(h("div", { class: "brain-tiles" },
    stat(String(r.used), t("Memory that served"), t("{0} of {1} memories", { 0: r.used, 1: r.memories })),
    stat(String(r.uses30), t("Uses (30 days)"), t("in {0} sessions", { 0: r.sessions30, count: r.sessions30 })),
    stat(String(r.picks30), t("Searched by agents"), t("they went looking"))));

  if (r.days.length) {
    const max = Math.max(...r.days.map((d) => d.n), 1);
    body.append(label(t("Per day")), card(h("div", { class: "brain-days" },
      ...r.days.map((d) => h("span", { title: `${shortDate(d.date)} · ${d.n}`, style: `--h:${Math.max(3, Math.round((d.n / max) * 100))}%` })))));
  }

  const item = (u: UsageItem, what: string) => row(u.text, [u.project, shortDate(u.date)].filter(Boolean).join(" · "),
    h("span", { class: "hub-tag", text: what }));

  let period: Period = "month";
  const topList = h("div", {});
  const drawTop = () => {
    clear(topList);
    const items = r.top[period] ?? [];
    topList.append(items.length
      ? card(...items.slice(0, 10).map((u) => item(u, t("{0}×", { 0: u.uses }))))
      : card(h("div", { class: "hub-note", text: t("Nothing here yet.") })));
  };
  body.append(h("div", { class: "brain-label-row" }, label(t("Most used")),
    segmented<Period>([["week", t("Week")], ["month", t("Month")], ["year", t("Year")], ["all", t("All")]], period, (p) => {
      period = p;
      drawTop();
    })), topList);
  drawTop();

  if (r.useful.length) {
    body.append(label(t("Most useful")), h("div", { class: "hub-note brain-under", text: t("They come back in the most sessions; a memory an agent searched for itself counts double.") }),
      card(...r.useful.slice(0, 10).map((u) => item(u, u.picks
        ? t("{0} sessions · searched {1}×", { 0: u.sessions, 1: u.picks })
        : t("{0} sessions", { 0: u.sessions, count: u.sessions })))));
  }
  if (r.unusedCount) {
    body.append(label(t("Never used")), card(...r.unused.slice(0, 10).map((u) => item(u, shortDate(u.date)))));
  }
}

// ── Sources ──────────────────────────────────────────────────────────────────

export async function memorySettingsPage(page: HTMLElement, ctx: HubContext) {
  page.append(ctx.hero("memorySettings", t("Sources"),
    t("Where your memory comes from, and the AIs it is plugged into. It all stays on this PC.")));
  const st = await withBrain(page, () => ctx.navigate("memorySettings"));
  if (!st) return;
  const redraw = () => ctx.navigate("memorySettings");

  // The index: how much is in it, read again, and brain's version.
  const indexCard = card(loading());
  page.append(label(t("Memory")), indexCard);
  void (async () => {
    let s: MemoryStatus | null = null;
    try {
      s = await Brain.json<MemoryStatus>(["status", "--json"]);
    } catch { /* shown as no index */ }
    clear(indexCard);
    const info = s?.rawIndex
      ? t("{0} messages indexed — level {1}", { 0: s.rawIndex.messages.toLocaleString(document.documentElement.lang || undefined), 1: s.depth })
      : t("No index");
    const again = button(t("Index again"), async () => {
      again.disabled = true;
      again.textContent = t("Reading your conversations…");
      try {
        await Brain.text(["index"]);
      } catch { /* the status says it */ }
      redraw();
    }, "", true);
    indexCard.append(row(info, `brain ${st.brain ?? "?"} · Node ${st.node ?? "?"}`, again));
    indexCard.append(divider(), row(t("Update brain"), t("Installs the latest version with npm."),
      button(t("Update"), async () => {
        indexCard.append(loading(t("Installing brain… (a minute or two)")));
        try {
          await Brain.install();
        } catch { /* the version line says it */ }
        redraw();
      }, "", true)));
    indexCard.append(divider(), row(t("Keep the memory and the Mochis up to date"),
      t("While Coucou runs, it wakes brain every 15 minutes: new conversations go in, and the Mochis whose time has come run."),
      toggle(st.wake, (on) => void Brain.setWake(on))));
    // A digest running now: how far it is, and the way to stop it.
    if (s?.digest?.running) indexCard.append(divider(), digestRow(s.digest.done, s.digest.total, redraw));
  })();

  // How deep brain reads: the text only, or each conversation summed up into memories by Claude.
  const depthCard = card(loading());
  page.append(label(t("Reading depth")), depthCard);
  const depths: [string, () => string, () => string][] = [
    ["search", () => t("Search only"), () => t("Searches the raw text. No AI, nothing leaves this PC.")],
    ["live", () => t("Live digest"), () => t("Claude sums up each new conversation into memories (decisions, lessons, facts) once it ends.")],
    ["full", () => t("Full backfill"), () => t("Also sums up your past conversations, a few each day, in the background.")],
  ];
  void (async () => {
    let current = "search";
    let sessions = 0;
    let perDay = 20;
    try {
      const s = await Brain.json<MemoryStatus>(["status", "--json"]);
      current = s.depth || "search";
      sessions = s.rawIndex?.sessions ?? 0;
      perDay = s.dailyLimit ?? 20;
    } catch { /* search */ }
    // Choosing a depth where Claude reads the conversations asks first: it spends the user's Claude limit.
    let asking: string | null = null;
    const apply = async (id: string) => {
      current = id;
      asking = null;
      draw();
      await Brain.text(["config", "set", "depth", id, "--json"]).catch(() => "");
    };
    const draw = () => {
      clear(depthCard);
      depths.forEach(([id, title, detail], i) => {
        if (i) depthCard.append(divider());
        const on = id === current;
        const pick = h("button", { class: on ? "brain-depth on" : "brain-depth", onclick: () => {
          if (id === current) return;
          if (id === "search") { void apply(id); return; }
          asking = id;
          draw();
        } }, h("span", { class: "brain-radio" }), h("div", { class: "text" }, h("div", { class: "title", text: title() }), h("div", { class: "detail", text: detail() })));
        depthCard.append(pick);
      });
      if (asking) {
        const id = asking;
        depthCard.append(divider(), row(
          t("This uses your own Claude account: Claude reads your past sessions (about {0} here), at most {1} a day, and it counts against your Claude usage limit. You can stop it at any time.", { 0: sessions, 1: perDay }),
          "",
          button(t("Cancel"), () => { asking = null; draw(); }, "", true),
          button(t("Turn on"), () => void apply(id), "primary", true)));
      }
      depthCard.append(h("div", { class: "hub-note", text: t("The Graph and the memories fill up as conversations are summed up; Search finds everything from the start.") }));
    };
    draw();
  })();

  // The AIs it is plugged into.
  page.append(label(t("Plug your memory into your AIs")),
    h("div", { class: "hub-note brain-under", text: t("Each AI gets the coucou-brain server and searches what you already did before answering. Coucou shows the change and backs the file up before writing it.") }));
  const aiCard = card(loading());
  page.append(aiCard);
  const diffPane = h("div", {});
  page.append(diffPane);
  void drawTargets(aiCard, diffPane, redraw);

  // Exports: ChatGPT and DeepSeek have no local server; claude.ai's history comes the same way.
  const pathField = h("input", { class: "hub-input", placeholder: "C:\\Users\\…\\Downloads\\export.zip" }) as HTMLInputElement;
  pathField.style.flex = "1";
  const importNote = h("div", { class: "hub-note" });
  const doImport = async (path: string) => {
    if (!path.trim()) return;
    clear(importNote);
    importNote.append(loading(t("Reading your conversations…")));
    try {
      const r = await Brain.json<{ ok?: boolean; error?: string; conversations?: number }>(["import", path.trim(), "--json"]);
      clear(importNote);
      importNote.textContent = r.ok
        ? t("Conversations imported: {0}", { 0: r.conversations ?? 0 })
        : t("That didn't work: {0}", { 0: r.error ?? "?" });
    } catch (err) {
      clear(importNote);
      importNote.textContent = t("That didn't work: {0}", { 0: (err as Error).message });
    }
  };
  page.append(label(t("Import a Claude.ai, ChatGPT or DeepSeek export")), card(
    h("div", { class: "hub-note", text: t("Ask the site for your data export: it arrives by email. Paste the path of the zip, or unzip it and choose its folder.") }),
    h("div", { class: "brain-actions" }, pathField,
      button(t("Import"), () => void doImport(pathField.value), "primary", true),
      button(t("Choose a folder…"), async () => {
        const folder = await Bridge.pickFolder(null);
        if (folder) {
          pathField.value = folder;
          void doImport(folder);
        }
      }, "", true)),
    importNote));

  // Clearing the index.
  const wipeRow = row(t("Clear index"), t("This action is irreversible."));
  const wipe = button(t("Clear index"), () => {
    clear(wipeRow);
    wipeRow.append(h("div", { class: "text" }, h("div", { class: "title", text: t("Clear index?") }),
      h("div", { class: "detail", text: t("This action is irreversible.") })),
      button(t("Cancel"), redraw, "", true),
      button(t("Clear"), async () => {
        try {
          await Brain.text(["wipe", "--yes", "--json"]);
        } catch { /* the status says it */ }
        redraw();
      }, "danger", true));
  }, "danger", true);
  wipeRow.append(wipe);
  page.append(label(t("Privacy")), card(wipeRow));
}

async function drawTargets(box: HTMLElement, diffPane: HTMLElement, redraw: () => void) {
  let targets: ConnectTarget[];
  try {
    targets = (await Brain.json<{ targets: ConnectTarget[] }>(["connect", "--json"])).targets;
  } catch (err) {
    clear(box);
    box.append(h("div", { class: "hub-note brain-error", text: t("That didn't work: {0}", { 0: (err as Error).message }) }));
    return;
  }
  clear(box);
  // installed ones first, then the ones to import, then the rest
  const rank = (x: ConnectTarget) => (x.kind === "export" ? 1 : x.installed ? 0 : 2);
  targets.sort((a, b) => rank(a) - rank(b));
  targets.forEach((x, i) => {
    if (i) box.append(divider());
    const status = x.kind === "export"
      ? t("Comes in with an export (below)")
      : x.note === "comments"
        ? t("Its settings file has comments: add the coucou-brain server by hand.")
        : x.connected ? t("Connected") : x.installed ? (x.file ?? "") : t("Not installed");
    const dot = h("span", { class: x.connected ? "brain-dot on" : "brain-dot" });
    let action: HTMLElement | null = null;
    if (x.kind !== "export" && x.installed && x.note !== "comments") {
      action = button(x.connected ? t("Disconnect") : t("Connect"), () => void showPlan(x, !x.connected, diffPane, redraw),
        x.connected ? "" : "primary", true);
    }
    const r = row(x.name, status, action);
    r.prepend(dot);
    box.append(r);
  });
}

/** The change, before and after, and the user's click before anything is written. */
async function showPlan(x: ConnectTarget, on: boolean, pane: HTMLElement, redraw: () => void) {
  clear(pane);
  pane.append(loading(t("Loading…")));
  let p: ConnectPlan;
  try {
    p = await Brain.json<ConnectPlan>(["connect", x.id, on ? "on" : "off", "--json"]);
  } catch (err) {
    clear(pane);
    pane.append(errorCard((err as Error).message, () => void showPlan(x, on, pane, redraw)));
    return;
  }
  clear(pane);
  if (p.error) {
    pane.append(errorCard(p.error, () => void showPlan(x, on, pane, redraw)));
    return;
  }
  const result = h("div", { class: "hub-note" });
  const write = async () => {
    try {
      const r = await Brain.json<ConnectResult>(["connect", x.id, on ? "on" : "off", "--yes", "--json"]);
      if (r.error) {
        result.textContent = t("That didn't work: {0}", { 0: r.error });
        return;
      }
      redraw();
    } catch (err) {
      result.textContent = t("That didn't work: {0}", { 0: (err as Error).message });
    }
  };
  const diff = diffLines(p.before, p.after);
  // Claude Code is two steps: its hooks in settings.json, and the server in its own list
  // (`claude mcp add`). The file can already be right while the second step is still to do.
  const otherStep = p.same && x.kind === "claude-code" && x.connected !== on;
  const note = !p.same ? t("A dated backup will be created before writing.")
    : otherStep ? (on ? t("settings.json is already right. Coucou adds the coucou-brain server to Claude Code with claude mcp add.") : t("settings.json is already right. Coucou removes the coucou-brain server from Claude Code with claude mcp remove."))
    : t("Nothing to change.");
  pane.append(card(
    h("div", { class: "brain-conv-title", text: t("Edit {0}", { 0: p.file }) }),
    h("div", { class: "hub-note", text: note }),
    p.same ? null : diff,
    h("div", { class: "brain-actions" },
      button(t("Cancel"), () => clear(pane), "", true),
      p.same && !otherStep ? null : button(t("Confirm & write"), () => void write(), "primary", true)),
    result));
  pane.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

/** A plain line diff: the lines that go away in red, the new ones in green, a little around them. */
export function diffLines(before: string, after: string): HTMLElement {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  // longest common subsequence, enough for settings files
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: [" " | "-" | "+", string][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push([" ", a[i]]); i++; j++; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push(["-", a[i++]]);
    else out.push(["+", b[j++]]);
  }
  while (i < n) out.push(["-", a[i++]]);
  while (j < m) out.push(["+", b[j++]]);
  // only the changes and 3 lines around them
  const keep = new Set<number>();
  out.forEach(([k], idx) => {
    if (k !== " ") for (let d = -3; d <= 3; d++) keep.add(idx + d);
  });
  const pre = h("pre", { class: "brain-diff" });
  let last = -1;
  out.forEach(([k, text], idx) => {
    if (!keep.has(idx)) return;
    if (last >= 0 && idx > last + 1) pre.append(h("div", { class: "gap", text: "…" }));
    pre.append(h("div", { class: k === "-" ? "del" : k === "+" ? "add" : "", text: `${k} ${text}` }));
    last = idx;
  });
  return pre;
}
