// Memory: your Claude conversations, indexed on this computer by coucou-brain.
// Search, Graph, Patterns, Usage and Sources. Port of FlowHubMemory.swift,
// FlowHubMemoryUsage.swift and MemoryGalaxy.swift, drawn the Windows app's way.

import { h, clear } from "../../views/dom";
import { t, N_ } from "../../i18n/i18n";
import { Bridge } from "../../core/bridge";
import { FlowBridge } from "../../core/flow";
import {
  Memory, brain, brainIndex, isMine, searchArgs, highlight, kindColor, kindName, usageItems, usageHasData, shortDate, project, hit, nodeColor,
  type BrainStatus, type ConversationDetail, type Graph, type MemoryInfo, type NodePage, type Pattern, type PatternsResponse,
  type Projected, type SearchResponse, type SearchResult, type SkillResult, type SourceFilter, type Suggestions,
  type UsageItem, type UsageList, type UsagePeriod, type UsageReport,
} from "../../core/memory";
import type { HubContext, PageId } from "../shell";
import { emptyState, glowCard } from "../hero";
import { button, card, divider, label, row, segmented, toggle } from "../ui";
import { renderDiff } from "../../settings/parts";

const CYAN = "#22D3EE";
/** What installs brain on Windows: npm 12 runs better-sqlite3's build only when allowed. */
export const INSTALL_COMMAND = "npm install -g coucou-brain --allow-scripts=better-sqlite3";

const lang = () => document.documentElement.lang || "en";
const errorText = (err: unknown) => String(err instanceof Error ? err.message : err).replace(/^Error:\s*/, "");

function warn(text: string): HTMLElement {
  return h("div", { class: "hub-warn", role: "alert", style: "overflow-wrap:anywhere", text });
}

function copyButton(text: string, title = t("Copy")): HTMLButtonElement {
  const b = button(title, async () => {
    if (await FlowBridge.copy(text)) {
      b.textContent = t("Copied!");
      setTimeout(() => (b.textContent = title), 1500);
    }
  }, "", true);
  return b;
}

/** The card that says what to do while brain is missing. */
function notInstalled(ctx: HubContext, page: PageId): HTMLElement {
  return glowCard(
    CYAN,
    h("div", { style: "font:700 15px var(--font)", text: t("Brain not installed") }),
    h("div", { class: "hub-note", style: "color:#b7bbc2", text: t("brain is an optional tool for indexing your Claude conversations. Install it with:") }),
    h("div", { class: "hub-row", style: "gap:8px" }, h("code", { class: "hub-code", text: INSTALL_COMMAND }), copyButton(INSTALL_COMMAND)),
    h("div", {}, button(t("Check again"), () => ctx.navigate(page), "", true)),
  );
}

/** brain missing, or its index empty: the card that says what to do, else null. */
async function readiness(ctx: HubContext, page: PageId): Promise<HTMLElement | null> {
  const info = await Memory.info();
  if (!info?.installed) return notInstalled(ctx, page);
  let status: BrainStatus;
  try {
    status = await brain<BrainStatus>(["status", "--json"]);
  } catch (err) {
    return warn(errorText(err));
  }
  if (status.rawIndex && status.rawIndex.messages > 0) return null;
  const out = h("div", {});
  const run = button(t("Index now"), async () => {
    run.disabled = true;
    run.textContent = t("Indexing…");
    try {
      await brainIndex();
      ctx.navigate(page);
    } catch (err) {
      run.disabled = false;
      run.textContent = t("Index now");
      clear(out);
      out.append(warn(errorText(err)));
    }
  }, "primary", true);
  return glowCard(
    CYAN,
    h("div", { style: "font:700 15px var(--font)", text: t("Index missing") }),
    h("div", { class: "hub-note", style: "color:#b7bbc2", text: t("Run brain index to build the search index.") }),
    h("div", {}, run),
    out,
  );
}

function sourceBadge(source: string): HTMLElement {
  const code = source === "code";
  return h("span", { class: "hub-memory-badge", style: `--badge:${code ? "#E07950" : CYAN}`, text: code ? "Claude Code" : "Claude.ai" });
}

function marked(text: string, query: string): HTMLElement {
  const el = h("span", {});
  for (const [piece, on] of highlight(text, query)) el.append(on ? h("mark", { text: piece }) : document.createTextNode(piece));
  return el;
}

// ── Search ────────────────────────────────────────────────────────────────────

export async function memorySearchPage(page: HTMLElement, ctx: HubContext) {
  page.append(ctx.hero("memorySearch", t("Search"), t("Search everything you did with your agents"), [], true));
  const gate = await readiness(ctx, "memorySearch");
  if (gate) {
    page.append(gate);
    return;
  }

  let query = "";
  let filter: SourceFilter = "all";
  let results: SearchResult[] = [];
  let total = 0;
  let selected: string | null = null;
  let suggestions: Suggestions | null = null;
  let token = 0;
  let left = false;
  let timer = 0;

  const input = h("input", { class: "hub-input", type: "search", placeholder: t("Search…"), spellcheck: "false", style: "flex:1" }) as HTMLInputElement;
  const filters = segmented<SourceFilter>([["all", t("All")], ["claude", "Claude.ai"], ["code", "Claude Code"]], filter, (next) => {
    filter = next;
    void runSearch(0);
  });
  page.append(h("div", { class: "hub-row", style: "gap:10px" }, input, filters));

  const listEl = h("div", { class: "hub-notes-list hub-memory-list" });
  const detail = h("div", { class: "hub-note-detail" });
  page.append(h("div", { class: "hub-notes" }, listEl, detail));

  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      query = input.value;
      void runSearch(0);
    }, 250);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      input.value = "";
      query = "";
      void runSearch(0);
    }
  });

  async function runSearch(offset: number) {
    const args = searchArgs(query, filter, offset);
    const mine = ++token;
    if (!args) {
      results = [];
      total = 0;
      drawList();
      return;
    }
    try {
      const resp = await brain<SearchResponse>(args);
      if (left || mine !== token) return;
      results = offset === 0 ? resp.results : [...results, ...resp.results];
      total = resp.total;
      if (offset === 0) selected = results[0]?.id ?? null;
      drawList();
      if (offset === 0) void drawDetail();
    } catch (err) {
      if (left || mine !== token) return;
      clear(listEl);
      listEl.append(warn(errorText(err)));
    }
  }

  function resultItem(r: SearchResult, q: string): HTMLElement {
    const meta = [r.projet, shortDate(r.date, lang())].filter(Boolean).join(" · ");
    const item = h("button", { class: r.id === selected ? "hub-note-item on" : "hub-note-item", onclick: () => {
      selected = r.id;
      drawList();
      void drawDetail();
    } },
      h("span", { class: "t" }, marked(r.titre || "—", q)),
      h("span", { class: "m" }, sourceBadge(r.source), document.createTextNode(` ${meta}`)),
    );
    if (q && r.extrait) item.append(h("span", { class: "x" }, marked(r.extrait, q)));
    return item;
  }

  function drawList() {
    clear(listEl);
    if (!query.trim()) {
      if (suggestions?.searches.length) {
        listEl.append(label(t("Try searching")));
        const chips = h("div", { class: "hub-memory-chips" });
        for (const s of suggestions.searches.slice(0, 8)) {
          chips.append(h("button", { class: "hub-memory-chip", text: s, onclick: () => {
            input.value = s;
            query = s;
            void runSearch(0);
          } }));
        }
        listEl.append(chips);
      }
      if (suggestions?.recent.length) {
        listEl.append(label(t("Recent conversations")));
        for (const r of suggestions.recent) listEl.append(resultItem(r, ""));
      }
      return;
    }
    if (!results.length) {
      listEl.append(h("div", { class: "hub-note", style: "padding:14px 4px", text: t("No results") }));
      return;
    }
    for (const r of results) listEl.append(resultItem(r, query));
    if (results.length < total) listEl.append(button(t("See more"), () => void runSearch(results.length), "", true));
  }

  async function drawDetail() {
    const id = selected;
    clear(detail);
    if (!id) {
      detail.append(emptyState(t("Search everything you did with your agents"), "thinking", CYAN));
      return;
    }
    let d: ConversationDetail;
    try {
      d = await brain<ConversationDetail>(["show", id, "--json"]);
    } catch (err) {
      if (selected === id) detail.append(warn(errorText(err)));
      return;
    }
    if (left || selected !== id) return;
    const meta = [d.projet, shortDate(d.date, lang())].filter(Boolean).join(" · ");
    const tools = h("div", { class: "hub-row", style: "gap:8px;flex-wrap:wrap;justify-content:flex-start" });
    if (d.source === "code") {
      tools.append(copyButton(`claude --resume ${d.id}`, t("Resume session")));
    } else if (d.lien) {
      tools.append(button(t("Open on Claude.ai"), () => void Bridge.openUrl(d.lien), "", true), copyButton(d.lien, t("Copy link")));
    }
    detail.append(
      h("div", { style: "display:flex;flex-direction:column;gap:6px;min-width:0" },
        h("h2", { text: d.titre || "—" }),
        h("div", { class: "hub-note" }, sourceBadge(d.source), document.createTextNode(` ${meta}`)),
      ),
      tools,
    );
    if (d.elements?.length) {
      detail.append(label(t("Retained elements")));
      const list = h("div", { style: "display:flex;flex-direction:column;gap:6px" });
      for (const e of d.elements) {
        list.append(h("div", { class: "hub-memory-element" },
          h("span", { class: "hub-memory-kind", style: `--kind:${kindColor(e.kind)}`, text: t(kindName(e.kind)) }),
          h("span", { text: e.texte }),
        ));
      }
      detail.append(list);
    } else {
      detail.append(h("div", { class: "hub-note", text: t("Not yet analyzed") }));
    }
    const shown = d.messages.slice(0, 8);
    const msgs = h("div", { style: "display:flex;flex-direction:column" });
    for (const m of shown) {
      const mine = isMine(m.role);
      msgs.append(h("div", { class: "hub-line solo" },
        h("div", {},
          h("div", { class: "who", style: `color:${mine ? CYAN : "#E07950"}`, text: mine ? t("You") : "Claude" }),
          h("div", { class: "said" }, marked(m.text.length > 1200 ? `${m.text.slice(0, 1200)}…` : m.text, query)),
        ),
      ));
    }
    detail.append(msgs);
    if (d.messages.length > shown.length) detail.append(h("div", { class: "hub-note", text: t("+ {0} more messages…", { 0: d.messages.length - shown.length }) }));
  }

  try {
    suggestions = await brain<Suggestions>(["suggest", "--json"]);
  } catch {
    suggestions = null;
  }
  selected = suggestions?.recent[0]?.id ?? null;
  drawList();
  void drawDetail();
  input.focus();
  ctx.onLeave = () => {
    left = true;
    window.clearTimeout(timer);
  };
}

// ── Graph ─────────────────────────────────────────────────────────────────────

/** The English name of a kind of node (the page translates it). */
export function graphKindName(kind: string): string {
  switch (kind) {
    case "moi": return N_("You");
    case "projet": return N_("Project");
    case "conv": return N_("Conversation");
    case "personne": return N_("Person");
    case "decision": return N_("Decision");
    case "lecon": return N_("Lesson");
    case "pref": return N_("Preference");
    case "fait": return N_("Fact");
    default: return kindName(kind);
  }
}

export async function memoryGraphPage(page: HTMLElement, ctx: HubContext) {
  page.append(ctx.hero("memoryGraph", t("Graph"), t("Drag to turn, scroll to zoom. Click a point to read it."), [], true));
  const gate = await readiness(ctx, "memoryGraph");
  if (gate) {
    page.append(gate);
    return;
  }
  let graph: Graph;
  try {
    graph = await brain<Graph>(["graph", "--json"]);
  } catch (err) {
    page.append(warn(errorText(err)));
    return;
  }
  if (!graph.nodes.length) {
    page.append(emptyState(t("Nothing found"), "sleeping", CYAN));
    return;
  }
  const nodes = graph.nodes.slice(0, 3000);
  const byId = new Set(nodes.map((n) => n.id));
  const edges = graph.edges.filter((e) => byId.has(e.from) && byId.has(e.to));
  const counter = graph.nodes.length > nodes.length
    ? t("3,000 of {0} nodes · {1} edges", { 0: graph.nodes.length, 1: graph.edges.length })
    : t("{0} nodes · {1} edges", { 0: nodes.length, 1: edges.length });

  let yaw = 0.6, pitch = -0.3, zoom = 1;
  let points: Projected[] = [];
  let hover: Projected | null = null;
  let selected: string | null = null;
  let left = false;

  const canvas = h("canvas", { class: "hub-memory-graph" }) as HTMLCanvasElement;
  const tip = h("div", { class: "hub-memory-tip", style: "display:none" });
  const side = h("div", { class: "hub-note-detail hub-memory-side" });
  page.append(
    h("div", { class: "hub-row", style: "justify-content:space-between" },
      h("span", { class: "hub-note", text: counter }),
      button(t("Recenter"), () => {
        yaw = 0.6;
        pitch = -0.3;
        zoom = 1;
        draw();
      }, "", true),
    ),
    h("div", { class: "hub-memory-graph-wrap" }, h("div", { style: "position:relative;min-width:0" }, canvas, tip), side),
  );

  // Drawn only when something changes: nothing runs while you just look.
  const pos = new Map<string, Projected>();
  function draw() {
    if (left) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, rect.width), hgt = Math.max(1, rect.height);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hgt * dpr);
    const g = canvas.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, hgt);
    points = project(nodes, w, hgt, yaw, pitch, zoom);
    pos.clear();
    for (const p of points) pos.set(p.node.id, p);
    g.lineWidth = 1;
    for (const e of edges) {
      const a = pos.get(e.from), b = pos.get(e.to);
      if (!a || !b) continue;
      const lit = selected && (e.from === selected || e.to === selected);
      g.strokeStyle = lit ? "rgba(34,211,238,0.55)" : `rgba(255,255,255,${(0.04 + 0.08 * Math.min(a.depth, b.depth)).toFixed(3)})`;
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
    }
    for (const p of points) {
      const big = p.node.kind === "moi" ? 7 : p.node.kind === "projet" ? 5 : 2.6;
      const r = big * (0.6 + 0.6 * p.depth) * Math.sqrt(zoom);
      g.globalAlpha = 0.35 + 0.65 * p.depth;
      g.fillStyle = nodeColor(p.node.kind);
      g.beginPath();
      g.arc(p.x, p.y, r, 0, Math.PI * 2);
      g.fill();
      if (p.node.id === selected || p.node.id === hover?.node.id) {
        g.globalAlpha = 1;
        g.strokeStyle = "#fff";
        g.lineWidth = 1.5;
        g.stroke();
        g.lineWidth = 1;
      }
    }
    g.globalAlpha = 1;
  }

  let drag: { x: number; y: number; moved: boolean } | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    drag = { x: e.clientX, y: e.clientY, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    const rect = canvas.getBoundingClientRect();
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
      yaw += dx * 0.008;
      pitch = Math.max(-1.4, Math.min(1.4, pitch + dy * 0.008));
      drag.x = e.clientX;
      drag.y = e.clientY;
      draw();
      return;
    }
    const next = hit(points, e.clientX - rect.left, e.clientY - rect.top);
    if (next?.node.id !== hover?.node.id) {
      hover = next;
      tip.textContent = next ? next.node.label : "";
      tip.style.display = next ? "" : "none";
      if (next) tip.style.transform = `translate(${Math.round(next.x + 10)}px, ${Math.round(next.y - 10)}px)`;
      draw();
    }
  });
  canvas.addEventListener("pointerup", (e) => {
    const rect = canvas.getBoundingClientRect();
    const wasDrag = drag?.moved;
    drag = null;
    if (wasDrag) return;
    const p = hit(points, e.clientX - rect.left, e.clientY - rect.top);
    selected = p?.node.id ?? null;
    draw();
    void drawSide();
  });
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    zoom = Math.max(0.4, Math.min(6, zoom * Math.exp(-e.deltaY * 0.0015)));
    draw();
  }, { passive: false });

  async function drawSide() {
    const id = selected;
    clear(side);
    if (!id) {
      side.append(h("div", { class: "hub-note", text: t("Click a point to read it.") }));
      return;
    }
    let p: NodePage;
    try {
      p = await brain<NodePage>(["page", id, "--json"]);
    } catch (err) {
      if (selected === id) side.append(warn(errorText(err)));
      return;
    }
    if (left || selected !== id) return;
    side.append(
      h("span", { class: "hub-memory-kind", style: `--kind:${nodeColor(p.kind)};align-self:flex-start`, text: t(graphKindName(p.kind)) }),
      h("h2", { style: "font-size:17px", text: p.title }),
    );
    if (p.date) side.append(h("div", { class: "hub-note", text: shortDate(p.date, lang()) }));
    if (p.firstRequest) side.append(h("div", { class: "hub-note", text: t("First request: “{0}”", { 0: p.firstRequest }) }));
    if (p.summary) side.append(h("div", { style: "font-size:13px;line-height:1.5", text: p.summary }));
    if (p.text) side.append(h("div", { style: "font-size:13px;line-height:1.5", text: p.text }));
    if (p.reason) side.append(h("div", { class: "hub-note", text: t("Why: {0}", { 0: p.reason }) }));
    for (const s of p.sections) {
      side.append(label(s.title));
      const ul = h("ul", { style: "margin:0;padding-inline-start:18px;display:flex;flex-direction:column;gap:4px;font-size:12.5px" });
      for (const item of s.items.slice(0, 12)) ul.append(h("li", { text: item }));
      side.append(ul);
    }
    const link = p.link;
    if (link) side.append(h("div", {}, button(t("Open on Claude.ai"), () => void Bridge.openUrl(link), "", true)));
  }

  const resize = new ResizeObserver(() => draw());
  resize.observe(canvas);
  draw();
  void drawSide();
  ctx.onLeave = () => {
    left = true;
    resize.disconnect();
  };
}

// ── Patterns ──────────────────────────────────────────────────────────────────

export async function memoryPatternsPage(page: HTMLElement, ctx: HubContext) {
  page.append(ctx.hero("memoryRecurrences", t("Patterns"), t("Could become a skill"), [], true));
  const gate = await readiness(ctx, "memoryRecurrences");
  if (gate) {
    page.append(gate);
    return;
  }
  let left = false;
  let running = false;
  let error = "";
  let data: PatternsResponse | null = null;
  const body = h("div", { style: "display:flex;flex-direction:column;gap:12px" });
  page.append(body);

  try {
    data = await brain<PatternsResponse>(["patterns", "--json", "--cached"]);
  } catch (err) {
    error = errorText(err);
  }

  // Only on a click: Claude reads the conversations, with the user's plan.
  async function analyze() {
    running = true;
    error = "";
    draw();
    try {
      data = await brain<PatternsResponse>(["patterns", "--json"]);
    } catch (err) {
      error = errorText(err);
    }
    running = false;
    if (!left) draw();
  }

  function draw() {
    clear(body);
    if (error) body.append(warn(t("That didn't work: {0}", { 0: error })));
    if (running) {
      body.append(emptyState(t("Claude is reading your conversations and projects… this can take a few minutes."), "thinking", CYAN));
      return;
    }
    if (!data?.generatedAt) {
      body.append(glowCard(
        CYAN,
        h("div", { class: "hub-note", style: "color:#b7bbc2", text: t("Claude reads your conversations and your project files, and finds the tasks you keep doing that could become a skill.") }),
        h("div", {}, button(t("Analyze my conversations"), () => void analyze(), "primary", true)),
      ));
      return;
    }
    body.append(h("div", { class: "hub-row", style: "justify-content:space-between" },
      h("span", { class: "hub-note", text: data.stale > 0 ? t("{0} projects have something new", { 0: data.stale }) : t("Updated {0}", { 0: shortDate(data.generatedAt, lang()) }) }),
      button(t("Read again"), () => void analyze(), "", true),
    ));
    if (!data.patterns.length) {
      body.append(emptyState(t("No repeated task found yet."), "sleeping", CYAN));
      return;
    }
    for (const p of data.patterns) body.append(patternCard(p));
  }

  function patternCard(p: Pattern): HTMLElement {
    const freq = p.freqJours ? ` ${t("· every {0} d", { 0: p.freqJours.toFixed(1) })}` : "";
    const out = h("div", {});
    const actions = h("div", { class: "hub-row", style: "gap:8px;justify-content:flex-start" });
    if (p.installe) actions.append(h("span", { class: "hub-memory-badge", style: "--badge:#34D399", text: t("Installed ✓") }));
    const create = button(p.skillPath ? t("See the skill") : t("Create the skill"), async () => {
      create.disabled = true;
      create.textContent = t("Claude is writing the skill…");
      try {
        const r = await brain<SkillResult>(["skill", p.id, "--json"]);
        clear(out);
        out.append(skillSheet(p, r));
      } catch (err) {
        clear(out);
        out.append(warn(t("That didn't work: {0}", { 0: errorText(err) })));
      }
      create.disabled = false;
      create.textContent = t("See the skill");
    }, "", true);
    actions.append(create);
    return card(
      h("div", { style: "display:flex;flex-direction:column;gap:6px" },
        h("div", { class: "hub-row", style: "justify-content:space-between;gap:12px" },
          h("b", { style: "font-size:14px", text: p.nom }),
          h("span", { class: "hub-note", text: `${t("{0} times", { 0: p.count })}${freq}` }),
        ),
        h("div", { style: "font-size:13px;line-height:1.5;color:var(--hub-body)", text: p.description }),
        p.projet ? h("div", { class: "hub-note", text: p.projet }) : null,
        p.sources?.length ? h("div", { class: "hub-note", text: t("Seen in {0}", { 0: p.sources.join(", ") }) }) : null,
        actions,
        out,
      ),
    );
  }

  function skillSheet(p: Pattern, r: SkillResult): HTMLElement {
    if (r.error) return warn(t("That didn't work: {0}", { 0: r.error }));
    const done = h("div", {});
    return h("div", { style: "display:flex;flex-direction:column;gap:8px;margin-top:8px" },
      h("b", { text: t("Read the skill before installing it") }),
      h("div", { class: "hub-note", text: t("It will be copied to ~/.claude/skills/{0}. A skill with the same name is backed up first.", { 0: r.name ?? p.skillName ?? "" }) }),
      h("pre", { class: "hub-memory-pre", text: r.markdown ?? "" }),
      h("div", { class: "hub-row", style: "gap:8px;justify-content:flex-start" },
        button(p.installe ? t("Install again") : t("Install in Claude Code"), async () => {
          clear(done);
          try {
            const res = await brain<SkillResult>(["install-skill", p.id, "--json"]);
            done.append(res.error ? warn(res.error) : h("div", { class: "hub-note", text: t("Installed in {0}", { 0: res.path ?? "" }) }));
          } catch (err) {
            done.append(warn(errorText(err)));
          }
        }, "primary", true),
      ),
      done,
    );
  }

  draw();
  ctx.onLeave = () => {
    left = true;
  };
}

// ── Usage ─────────────────────────────────────────────────────────────────────

export async function memoryUsagePage(page: HTMLElement, ctx: HubContext) {
  page.append(ctx.hero("memoryUsage", t("Usage"), t("Which memories your agents actually use. Counted on this computer only."), [], true));
  const gate = await readiness(ctx, "memoryUsage");
  if (gate) {
    page.append(gate);
    return;
  }
  let report: UsageReport | null = null;
  let list: UsageList = "useful";
  let period: UsagePeriod = "month";
  let shownCount = 20;
  const body = h("div", { style: "display:flex;flex-direction:column;gap:14px" });
  page.append(body);

  async function load() {
    try {
      report = await brain<UsageReport>(["usage", "--json"]);
    } catch {
      report = null;
      clear(body);
      body.append(warn(t("Couldn't read the usage. Update brain, then come back.")));
      return;
    }
    draw();
  }

  async function move(ids: string[], restore: boolean) {
    if (!ids.length) return;
    try {
      await brain([restore ? "restore" : "archive", "--json", ...ids]);
    } catch (err) {
      body.prepend(warn(errorText(err)));
      return;
    }
    await load();
  }

  function stat(title: string, value: string, note: string): HTMLElement {
    return h("div", { class: "hub-card hub-memory-stat" },
      h("div", { class: "hub-label", style: "margin:0", text: title }),
      h("div", { class: "v", text: value }),
      h("div", { class: "hub-note", text: note }),
    );
  }

  function itemRow(it: UsageItem): HTMLElement {
    const count = list === "never" || list === "archived" ? shortDate(it.date, lang())
      : it.picks > 0 ? t("{0} sessions · searched {1}×", { 0: it.sessions, 1: it.picks }) : t("{0} sessions", { 0: it.sessions });
    const restore = list === "archived";
    return h("div", { class: "hub-memory-usage-row" },
      h("span", { class: "hub-memory-kind", style: `--kind:${kindColor(it.kind)}`, text: t(kindName(it.kind)) }),
      h("div", { style: "flex:1;min-width:0;display:flex;flex-direction:column;gap:2px" },
        h("span", { style: "font-size:13px;line-height:1.45", text: it.text }),
        h("span", { class: "hub-note", text: [it.project, count].filter(Boolean).join(" · ") }),
      ),
      list === "used" ? h("span", { class: "hub-note", text: t("{0}×", { 0: it.uses }) }) : null,
      button(restore ? t("Bring back") : t("Archive"), () => void move([it.id], restore), "", true),
    );
  }

  function draw() {
    clear(body);
    if (!report || !usageHasData(report)) {
      body.append(emptyState(t("No agent has used your memory yet. This page fills up as Claude Code works with it."), "sleeping", CYAN));
      return;
    }
    const r = report;
    body.append(h("div", { class: "hub-memory-stats" },
      stat(t("Uses (30 days)"), String(r.uses30), t("in {0} sessions", { 0: r.sessions30 })),
      stat(t("Memory that served"), String(r.used), t("{0} of {1} memories", { 0: r.used, 1: r.memories })),
      stat(t("Searched by agents"), String(r.picks30), t("they went looking")),
      stat(t("Never used"), String(r.unusedCount), t("older than 2 weeks")),
    ));
    const tabs = segmented<UsageList>([
      ["useful", t("Most useful")], ["used", t("Most used")], ["never", t("Never used")], ["archived", t("Archived")],
    ], list, (next) => {
      list = next;
      shownCount = 20;
      draw();
    });
    body.append(h("div", { class: "hub-row", style: "gap:10px;flex-wrap:wrap;justify-content:flex-start" }, tabs,
      list === "used" ? segmented<UsagePeriod>([["week", t("This week")], ["month", t("30d")], ["year", t("Year")], ["all", t("All")]], period, (next) => {
        period = next;
        draw();
      }) : null,
    ));
    const detailText = list === "useful" ? t("They come back in the most sessions; a memory an agent searched for itself counts double.")
      : list === "never" ? t("{0} memories no agent has needed yet, the oldest first. Archiving them won't make your agents faster: a search takes a few milliseconds, and these memories never reach them anyway. It's tidying, and it can be undone.", { 0: r.unusedCount })
        : list === "archived" ? t("Out of what your agents read, kept aside. Bring one back whenever you want.") : "";
    if (detailText) body.append(h("div", { class: "hub-note", text: detailText }));
    const items = usageItems(r, list, period);
    if (list === "never" && items.length) {
      const confirm = h("div", {});
      body.append(h("div", {}, button(t("Archive all ({0})", { 0: items.length }), () => {
        clear(confirm);
        confirm.append(h("div", { class: "hub-warn", style: "display:flex;align-items:center;gap:10px" },
          h("span", { style: "flex:1" }, h("b", { text: t("Archive {0} memories?", { 0: items.length }) }), document.createTextNode(` ${t("They leave what your agents read. Nothing is deleted: the Archived tab brings them back.")}`)),
          button(t("Archive"), () => void move(items.map((i) => i.id), false), "danger", true),
          button(t("Cancel"), () => clear(confirm), "", true),
        ));
      }, "", true)), confirm);
    }
    if (list === "archived" && items.length) {
      body.append(h("div", {}, button(t("Bring all back"), () => void move(items.map((i) => i.id), true), "", true)));
    }
    if (!items.length) {
      body.append(h("div", { class: "hub-note", text: t("Nothing here yet.") }));
      return;
    }
    const box = card();
    items.slice(0, shownCount).forEach((it, i) => {
      if (i) box.append(divider());
      box.append(itemRow(it));
    });
    body.append(box);
    if (items.length > shownCount) {
      body.append(h("div", {}, button(t("Show {0} more", { 0: Math.min(20, items.length - shownCount) }), () => {
        shownCount += 20;
        draw();
      }, "", true)));
    }
    if (r.projects.length) {
      body.append(label(t("By project")));
      const most = Math.max(...r.projects.map((p) => p.n), 1);
      const bars = card();
      for (const p of r.projects.slice(0, 8)) {
        bars.append(h("div", { class: "hub-memory-bar" },
          h("span", { class: "n", text: p.name }),
          h("span", { class: "b" }, h("i", { style: `width:${Math.round((p.n / most) * 100)}%` })),
          h("span", { class: "hub-note", text: String(p.n) }),
        ));
      }
      body.append(bars);
    }
  }

  await load();
}

// ── Sources (settings) ────────────────────────────────────────────────────────

/** brain's reading depths: id, title, line (English; the page translates). */
export const DEPTHS: [string, string, string][] = [
  ["search", N_("Search only"), N_("Searches the raw text")],
  ["live", N_("Live digest"), N_("Summarises each new conversation")],
  ["full", N_("Full replay"), N_("Replays the whole history")],
];

export async function memorySourcesPage(page: HTMLElement, ctx: HubContext) {
  page.append(ctx.hero("memorySources", t("Sources"), t("What Coucou indexes, and what Claude Code receives from it."), [], true));
  const info = await Memory.info();
  const redraw = () => ctx.navigate("memorySources");
  if (!info?.installed) {
    page.append(notInstalled(ctx, "memorySources"));
    return;
  }
  let status: BrainStatus | null = null;
  try {
    status = await brain<BrainStatus>(["status", "--json"]);
  } catch (err) {
    page.append(warn(errorText(err)));
  }

  // Where things stand, and Index now.
  const indexNote = h("div", {});
  const indexNow = button(t("Index now"), async () => {
    indexNow.disabled = true;
    indexNow.textContent = t("Indexing…");
    clear(indexNote);
    try {
      await brainIndex();
      redraw();
    } catch (err) {
      indexNow.disabled = false;
      indexNow.textContent = t("Index now");
      indexNote.append(warn(errorText(err)));
    }
  }, "", true);
  const idx = status?.rawIndex;
  page.append(glowCard(
    CYAN,
    h("div", { style: "font:700 15px var(--font)", text: idx && idx.messages > 0 ? t("{0} messages indexed — level {1}", { 0: idx.messages.toLocaleString(lang()), 1: status?.depth ?? "search" }) : t("No index") }),
    status?.pause ? h("div", { class: "hub-note", text: t("Paused: {0}", { 0: status.pause }) }) : "",
    h("div", {}, indexNow),
    indexNote,
  ));

  // Sources
  const importNote = h("div", {});
  const importButton = button(t("Import Claude.ai export"), async () => {
    clear(importNote);
    importButton.disabled = true;
    try {
      const out = await Memory.importExport();
      if (out !== null) importNote.append(h("div", { class: "hub-note", style: "color:#34d399", text: t("Imported.") }));
    } catch (err) {
      importNote.append(warn(errorText(err)));
    }
    importButton.disabled = false;
  }, "", true);
  page.append(label(t("Sources")), card(
    // Automatic only while the hourly task runs; else Index now does it.
    row("Claude Code", null, info.schedule ? h("span", { class: "hub-memory-badge", style: "--badge:#34D399", text: t("Indexed automatically") }) : null),
    divider(),
    row("Claude.ai", t("The .zip from claude.ai › Settings › Privacy › Export data."), importButton),
    importNote,
  ));

  // The hourly index, as a Windows scheduled task: only on the user's click.
  if (info.schedule !== null) {
    const note = h("div", {});
    const sw = toggle(info.schedule, async (on) => {
      clear(note);
      try {
        await Memory.scheduleSet(on);
      } catch (err) {
        note.append(warn(errorText(err)));
      }
    });
    page.append(label(t("Indexing")), card(
      row(t("Index every hour"), t("A Windows scheduled task runs brain index in the background, even when Coucou is closed. Off, Coucou indexes when you click Index now."), sw),
      note,
    ));
  }

  // What Claude Code receives.
  page.append(label(t("What Claude Code receives")), card(hooksRow(info, redraw), divider(), mcpRow(info, redraw)));

  // Depth
  const depthCard = card();
  const current = status?.depth ?? "search";
  DEPTHS.forEach(([id, title, detail], i) => {
    if (i) depthCard.append(divider());
    depthCard.append(h("button", { class: "hub-memory-depth", "aria-pressed": id === current, onclick: async () => {
      try {
        await brain(["config", "set", "depth", id, "--json"]);
      } catch {
        /* the page drawn again shows the depth brain kept */
      }
      redraw();
    } },
      h("span", { class: id === current ? "dot on" : "dot" }),
      h("span", { style: "display:flex;flex-direction:column;gap:2px" }, h("b", { text: t(title) }), h("span", { class: "hub-note", text: t(detail) })),
    ));
  });
  page.append(label(t("Reading depth")), depthCard, h("div", { class: "hub-note", style: "padding:0 4px", text: t("Live digest and Full replay ask Claude Code to read your conversations: it uses your Claude plan.") }));

  // Privacy
  const wipeConfirm = h("div", {});
  page.append(label(t("Privacy")), card(
    row(t("Open folder"), info.folder, button(t("Open folder"), () => void Memory.openFolder(), "", true)),
    divider(),
    row(t("Clear index"), null, button(t("Clear index"), () => {
      clear(wipeConfirm);
      wipeConfirm.append(h("div", { class: "hub-warn", style: "display:flex;align-items:center;gap:10px" },
        h("span", { style: "flex:1" }, h("b", { text: t("Clear index?") }), document.createTextNode(` ${t("This action is irreversible.")}`)),
        button(t("Clear"), async () => {
          try {
            await brain(["wipe", "--yes", "--json"]);
          } catch (err) {
            clear(wipeConfirm);
            wipeConfirm.append(warn(errorText(err)));
            return;
          }
          redraw();
        }, "danger", true),
        button(t("Cancel"), () => clear(wipeConfirm), "", true),
      ));
    }, "danger", true)),
    wipeConfirm,
  ));
}

/** Brain's hooks in ~/.claude/settings.json: the diff first, written only on Confirm. */
function hooksRow(info: MemoryInfo, redraw: () => void): HTMLElement {
  const sheet = h("div", {});
  const on = info.hooks;
  const toggleButton = button(on ? t("Turn off") : t("Turn on"), async () => {
    clear(sheet);
    let plan;
    try {
      plan = await Memory.hooksPreview(!on);
    } catch (err) {
      sheet.append(warn(errorText(err)));
      return;
    }
    const fingerprint = plan.fingerprint;
    sheet.append(h("div", { class: "hub-memory-sheet" },
      h("b", { text: t("Edit ~/.claude/settings.json") }),
      h("div", { class: "hub-note", text: t("A dated backup will be created before writing.") }),
      renderDiff(plan.diff),
      h("div", { class: "hub-row", style: "gap:8px;justify-content:flex-start" },
        button(t("Confirm & write"), async () => {
          try {
            await Memory.hooksApply(!on, fingerprint);
          } catch (err) {
            sheet.append(warn(errorText(err)));
            return;
          }
          redraw();
        }, "primary", true),
        button(t("Cancel"), () => clear(sheet), "", true),
      ),
    ));
  }, on ? "" : "primary", true);
  return h("div", {}, row(t("Brain hooks"), t("Adds the brain context to every Claude Code session"), toggleButton), sheet);
}

/** Brain's MCP server, added with Claude Code's own `claude mcp` command, shown first. */
function mcpRow(info: MemoryInfo, redraw: () => void): HTMLElement {
  const sheet = h("div", {});
  const on = info.mcp;
  const toggleButton = button(on ? t("Turn off") : t("Turn on"), async () => {
    clear(sheet);
    let command: string;
    try {
      command = await Memory.mcpPreview(!on);
    } catch (err) {
      sheet.append(warn(errorText(err)));
      return;
    }
    sheet.append(h("div", { class: "hub-memory-sheet" },
      h("b", { text: t("Coucou will run this command:") }),
      h("code", { class: "hub-code", text: command }),
      h("div", { class: "hub-row", style: "gap:8px;justify-content:flex-start" },
        button(t("Run"), async () => {
          try {
            await Memory.mcpApply(!on);
          } catch (err) {
            sheet.append(warn(errorText(err)));
            return;
          }
          redraw();
        }, "primary", true),
        button(t("Cancel"), () => clear(sheet), "", true),
      ),
    ));
  }, on ? "" : "primary", true);
  return h("div", {}, row(t("MCP server"), t("brain_search, brain_get… available in Claude Code"), toggleButton), sheet);
}
