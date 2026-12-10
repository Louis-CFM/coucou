// Before Memory and the Mochis: Node.js, then coucou-brain, then a first read of the
// conversations. One card that says what is missing and does it on the user's click.
// The Mac ships brain with the app; Windows and Linux install it with npm (brain.rs).

import { h, clear } from "../../views/dom";
import { t } from "../../i18n/i18n";
import { Brain, NODE_MAJOR, nodeMajor, type BrainStatus } from "../../core/brain";
import { glowCard } from "../hero";
import { button } from "../ui";

const GREEN = "#34D399";

/** What is still missing before brain can answer. */
export type BrainNeed = "node" | "brain" | "memory" | null;

export function brainNeed(st: BrainStatus): BrainNeed {
  if (nodeMajor(st.node) < NODE_MAJOR || !st.npm) return "node";
  if (!st.brain) return "brain";
  if (!st.memory) return "memory";
  return null;
}

/**
 * The page's content when brain is ready; otherwise the card that sets it up, and null.
 * `again` draws the page once more (after Node, brain or the first index arrive).
 */
export async function withBrain(page: HTMLElement, again: () => void): Promise<BrainStatus | null> {
  const st = await Brain.status();
  const need = brainNeed(st);
  if (!need) return st;
  page.append(setupCard(st, need, again));
  return null;
}

function setupCard(st: BrainStatus, need: Exclude<BrainNeed, null>, again: () => void): HTMLElement {
  const body = h("div", { class: "brain-setup" });
  const note = h("div", { class: "hub-note" });
  const actions = h("div", { class: "brain-actions" });

  const busy = (text: string) => {
    clear(actions);
    actions.append(h("div", { class: "brain-busy" }, h("span", { class: "brain-spinner" }), h("span", { text })));
    note.textContent = "";
  };
  const failed = (message: string) => {
    note.textContent = t("That didn't work: {0}", { 0: message });
    note.classList.add("brain-error");
  };

  const firstIndex = async () => {
    busy(t("Reading your conversations…"));
    try {
      await Brain.text(["index"]);
      again();
    } catch (err) {
      failed((err as Error).message);
      draw();
    }
  };

  const draw = () => {
    clear(actions);
    if (need === "node") {
      body.querySelector(".brain-title")!.textContent = t("Memory needs Node.js");
      body.querySelector(".brain-detail")!.textContent = st.node
        ? t("brain runs on Node.js {0} or later; this PC has {1}.", { 0: NODE_MAJOR, 1: st.node })
        : t("brain, the engine of Memory and the Mochis, runs on Node.js. Coucou installs it with winget, or opens its download page.");
      actions.append(
        button(t("Install Node.js"), () => void Brain.getNode(), "primary"),
        button(t("Check again"), again),
      );
    } else if (need === "brain") {
      body.querySelector(".brain-title")!.textContent = t("Set up the memory");
      body.querySelector(".brain-detail")!.textContent =
        t("Coucou installs brain (free and open source) with npm, then reads your conversations with Claude Code, Codex, Gemini and the others. Everything stays on this PC.");
      actions.append(button(t("Install brain"), async () => {
        busy(t("Installing brain… (a minute or two)"));
        try {
          await Brain.install();
          await firstIndex();
        } catch (err) {
          failed((err as Error).message);
          draw();
        }
      }, "primary"));
    } else {
      body.querySelector(".brain-title")!.textContent = t("Set up the memory");
      body.querySelector(".brain-detail")!.textContent =
        t("brain is installed. It reads your conversations with Claude Code, Codex, Gemini and the others once; then Coucou keeps it up to date.");
      actions.append(button(t("Build my memory"), () => void firstIndex(), "primary"));
    }
  };

  body.append(
    h("div", { class: "brain-title" }),
    h("div", { class: "brain-detail" }),
    actions,
    note,
  );
  draw();
  return glowCard(GREEN, body);
}

/** A spinner and a line, while brain works. */
export function loading(text = t("Loading your memory…")): HTMLElement {
  return h("div", { class: "brain-busy" }, h("span", { class: "brain-spinner" }), h("span", { text }));
}

/** brain answered with an error: its words, and a way to try again. */
export function errorCard(message: string, again: () => void): HTMLElement {
  return glowCard("#FF6B6B",
    h("div", { class: "hub-note brain-error", text: t("That didn't work: {0}", { 0: message }) }),
    h("div", { class: "brain-actions" }, button(t("Retry"), again)));
}

/** A date from brain ("2026-12-10" or ISO), short, in the user's language. */
export function shortDate(iso: string | null | undefined, withTime = false): string {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  const lang = document.documentElement.lang || undefined;
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  try {
    if (withTime && sameDay) return new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit" }).format(d);
    return new Intl.DateTimeFormat(lang, withTime
      ? { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }
      : { day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" }).format(d);
  } catch {
    return d.toLocaleDateString();
  }
}
