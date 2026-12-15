// Memory › Copies: what you copy, kept at hand. Port of ClipKeeper.swift's page; the watching and
// the keeping are Rust's (src-tauri/src/clips.rs).

import { invoke } from "@tauri-apps/api/core";
import { h, clear } from "../../views/dom";
import { t } from "../../i18n/i18n";
import { IS_TAURI, onEvent } from "../../core/bridge";
import type { HubContext } from "../shell";
import { button, card, divider, iconButton, label, toggle } from "../ui";

interface Clip {
  id: string;
  text: string;
  date: number;
  app?: string;
  summary?: string;
  corrected?: string;
}

interface ClipsView {
  watching: boolean;
  recent: Clip[];
  kept: Clip[];
  working: string[];
  failed: string[];
  ai: boolean;
}

const EMPTY: ClipsView = { watching: true, recent: [], kept: [], working: [], failed: [], ai: false };

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!IS_TAURI) return null;
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    console.error(`[coucou] ${cmd} failed`, err);
    return null;
  }
}

const Clips = {
  view: async () => (await call<ClipsView>("clips_view")) ?? EMPTY,
  setWatch: (on: boolean) => call<void>("clips_set_watch", { on }),
  keep: (id: string) => call<void>("clips_keep", { id }),
  keepNow: async () => (await call<boolean>("clips_keep_now")) ?? false,
  remove: (id: string) => call<void>("clips_remove", { id }),
  copy: (text: string) => call<boolean>("clips_copy", { text }),
  rework: (id: string, kind: "summary" | "correction") => call<void>("clips_rework", { id, kind }),
  apply: (id: string) => call<void>("clips_apply_correction", { id }),
  drop: (id: string) => call<void>("clips_drop_correction", { id }),
};

/** "2 minutes ago", "yesterday", in the user's language. */
function relative(ms: number): string {
  const lang = document.documentElement.lang || undefined;
  const s = Math.round((ms - Date.now()) / 1000);
  try {
    const f = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
    if (Math.abs(s) < 60) return f.format(s, "second");
    if (Math.abs(s) < 3600) return f.format(Math.round(s / 60), "minute");
    if (Math.abs(s) < 86400) return f.format(Math.round(s / 3600), "hour");
    return f.format(Math.round(s / 86400), "day");
  } catch {
    return new Date(ms).toLocaleString();
  }
}

const meta = (c: Clip) => [c.app, relative(c.date)].filter(Boolean).join(" · ");

export async function clipsPage(page: HTMLElement, ctx: HubContext) {
  let view = await Clips.view();
  let search = "";
  const nothing = h("div", { class: "hub-note" });
  const keepNow = button(t("Keep what's copied"), async () => {
    nothing.textContent = (await Clips.keepNow()) ? "" : t("The clipboard holds no text right now.");
  }, "primary");
  const watch = h("label", { class: "clips-watch" },
    toggle(view.watching, (on) => void Clips.setWatch(on)), h("span", { text: t("Watch the clipboard") }));
  page.append(ctx.hero("clips", t("Copies"),
    t("What you copy, kept at hand. The last copies stay in memory only; the ones you keep are saved on this PC."), [watch, keepNow]));
  page.append(nothing);

  const keptHead = h("div", { class: "brain-label-row" });
  const keptList = h("div", { class: "clips-kept" });
  const recentList = h("div", {});
  page.append(keptHead, keptList,
    h("div", { class: "brain-label-row" }, label(t("Last copies")), h("span", { class: "hub-note", text: t("In memory only, gone when Coucou quits") })),
    recentList);

  const searchField = h("input", { class: "hub-input", placeholder: t("Search your copies") }) as HTMLInputElement;
  searchField.style.width = "240px";
  searchField.addEventListener("input", () => { search = searchField.value; drawKept(); });

  const keptCard = (c: Clip) => {
    const busy = view.working.includes(c.id);
    const el = card(h("div", { class: "clips-text", text: c.text }));
    if (c.summary) el.append(h("div", { class: "clips-summary" }, h("span", { class: "clips-spark", text: "✦" }), h("span", { text: c.summary })));
    if (c.corrected) {
      el.append(h("div", { class: "clips-corrected" },
        h("div", { class: "clips-corrected-title", text: `✓ ${t("Corrected")}` }),
        h("div", { class: "clips-text", text: c.corrected }),
        h("div", { class: "brain-actions" },
          button(t("Replace"), () => void Clips.apply(c.id), "primary", true),
          button(t("Copy"), () => void Clips.copy(c.corrected!), "", true),
          button(t("Dismiss"), () => void Clips.drop(c.id), "", true))));
    }
    const summarize = button(t("Summarize"), () => void Clips.rework(c.id, "summary"), "", true);
    const correct = button(t("Correct"), () => void Clips.rework(c.id, "correction"), "", true);
    summarize.disabled = correct.disabled = busy || !view.ai;
    if (!view.ai) summarize.title = correct.title = t("Connect Claude in Settings → Chat to summarize or correct");
    el.append(h("div", { class: "clips-foot" },
      h("span", { class: "hub-note", text: meta(c) }),
      view.failed.includes(c.id) ? h("span", { class: "hub-note brain-error", text: t("Claude couldn't answer, try again") }) : null,
      h("span", { class: "spacer" }),
      busy ? h("span", { class: "brain-spinner" }) : null,
      summarize, correct,
      iconButton("copy", t("Copy"), () => void Clips.copy(c.text)),
      iconButton("trash", t("Delete"), () => void Clips.remove(c.id))));
    return el;
  };

  const drawKept = () => {
    clear(keptHead);
    keptHead.append(h("div", { class: "clips-head" }, label(t("Kept")), h("span", { class: "clips-count", text: String(view.kept.length) })));
    if (view.kept.length > 3) keptHead.append(searchField);
    clear(keptList);
    const q = search.trim().toLowerCase();
    const shown = q ? view.kept.filter((c) => c.text.toLowerCase().includes(q) || (c.summary ?? "").toLowerCase().includes(q)) : view.kept;
    if (!view.kept.length) {
      keptList.append(h("div", { class: "hub-note", text: t("Nothing kept yet. Copy a text anywhere, then click Keep below, or Keep what's copied above.") }));
    }
    for (const c of shown) keptList.append(keptCard(c));
  };

  const drawRecent = () => {
    clear(recentList);
    if (!view.recent.length) {
      recentList.append(h("div", { class: "hub-note", text: view.watching ? t("Copy a text: it shows up here.") : t("The clipboard isn't watched. Turn it on above, or keep what's copied by hand.") }));
      return;
    }
    const box = card();
    box.classList.add("clips-recent");
    view.recent.forEach((c, i) => {
      if (i) box.append(divider());
      box.append(h("div", { class: "clips-row" },
        h("div", { class: "clips-row-text" }, h("div", { class: "clips-line", text: c.text }), h("div", { class: "hub-note", text: meta(c) })),
        iconButton("copy", t("Copy"), () => void Clips.copy(c.text)),
        button(t("Keep"), () => void Clips.keep(c.id), "primary", true)));
    });
    recentList.append(box);
  };

  drawKept();
  drawRecent();
  const off = await onEvent<null>("clips-changed", async () => {
    view = await Clips.view();
    drawKept();
    drawRecent();
  });
  ctx.onLeave = () => off();
}
