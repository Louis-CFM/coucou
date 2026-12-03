// The onboarding's page (port of the Mac's OnboardingView.swift, in the Coucou
// window rather than a window of its own: on Windows a webview created after
// launch comes up blank). It covers the window: the island at the top where
// Mochi sleeps, Mochi in the middle with his sentence typed under him, the
// step's controls, the troupe of pills walking at the bottom, and Back / Skip.
//
// What it writes, it writes the way Settings does: an agent's config only
// after its exact diff was shown and "Plug in" clicked (with the dated backup
// and the fingerprint check of hooks.rs and agents.rs), keys only into the
// Credential Manager, the pills through the settings. The steps and where they
// lead are ./flow.ts.

import "./onboarding.css";
import { Bridge, emitToWindow, onEvent } from "../core/bridge";
import { pillDefinition } from "../core/pills";
import type { BotEmoteName, BotStateName } from "../core/layout";
import type { Settings } from "../core/state";
import { backdrop, liveMochi, troupe, type MochiSpec } from "../hub/hero";
import { TRY_EVENTS } from "../island/onboarding-try";
import { Sound } from "../core/sound";
import { clear, h } from "../views/dom";
import { renderDiff } from "../settings/parts";
import { t } from "../i18n/i18n";
import {
  OnboardingFlow, isBackShortcut, serviceValues, type OnboardingAgent, type Service, type Step,
} from "./flow";

/** What the onboarding needs from the Coucou window. */
export interface OnboardingHost {
  /** The settings as the window has them now. */
  settings(): Settings;
  /** Saves the declared pills (the island follows). */
  setDeclared(active: string[]): Promise<void>;
  /** The end: the window shows its pages again. */
  finished(): void;
}

/** Where the keys are kept, by name (secrets.rs). */
const KEY_STORE = navigator.userAgent.includes("Windows")
  ? "Windows Credential Manager"
  : "Secret Service (GNOME Keyring, KWallet)";

/** The island window (lib.rs). */
const ISLAND = "island";

/** An agent's colour: its pill's, Claude Code's own orange. */
function agentColor(id: string): string {
  if (id === "claude") return "#D97757";
  return pillDefinition(`agent_${id}`)?.color ?? "#C0C4CC";
}

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

let open: Onboarding | null = null;

/** Opens the onboarding over the window (a second call brings back the one open). */
export async function openOnboarding(host: OnboardingHost, opts: { resume: boolean; replay: boolean }) {
  if (open) return;
  const state = await Bridge.onboardingState();
  const s = host.settings();
  const flow = new OnboardingFlow({
    step: opts.resume && state?.step && state.step !== "done" ? (state.step as Step) : "wake",
    name: state?.name ?? "",
    pills: s.activeIntegrations,
    mainPill: s.mainPill,
  });
  open = new Onboarding(host, flow, opts);
  await open.start();
}

class Onboarding {
  private readonly root: HTMLElement;
  private readonly line = h("div", { class: "onb-line" });
  private readonly controls = h("div", { class: "onb-controls" });
  private readonly foot = h("div", { class: "onb-foot" });
  private readonly hero: HTMLElement;
  private readonly engine;
  private stageCanvas = h("canvas", { class: "onb-stage" }) as HTMLCanvasElement;
  private stageKey = "";
  /** Goes up at every page change: a page's timers check it, so none acts on the next page. */
  private epoch = 0;
  private typing: number | null = null;
  private unlisten: (() => void)[] = [];
  private readonly onKey = (e: KeyboardEvent) => {
    if (isBackShortcut(e)) {
      e.preventDefault();
      this.back();
    }
  };

  // Screen 3: the hooks.
  private hookPhase: "choose" | "review" | "trying" | "done" = "choose";
  private hookError = "";
  /** Screen 5b: what is typed, until Connect; what is connected. */
  private drafts: Record<string, string> = {};
  private connected = new Set<string>();

  constructor(
    private readonly host: OnboardingHost,
    private readonly flow: OnboardingFlow,
    private readonly opts: { resume: boolean; replay: boolean },
  ) {
    const sky = h("canvas", { class: "onb-sky" }) as HTMLCanvasElement;
    const mochi = h("canvas", { class: "onb-mochi" }) as HTMLCanvasElement;
    this.hero = h("div", { class: "onb-hero" }, mochi);
    this.engine = liveMochi(mochi, "#F5F6F8", "idle");
    const island = h("div", { class: "onb-island" });
    const close = h("button", {
      class: "onb-close",
      title: t("Close"),
      "aria-label": t("Close"),
      text: "✕",
      onclick: () => this.close(this.opts.replay),
    });
    this.root = h("div", { class: "onb", role: "dialog", "aria-modal": "true" },
      sky, island, close,
      h("div", { class: "onb-center" }, this.hero, this.line, this.controls),
      this.stageCanvas,
      this.foot,
    );
    backdrop(sky, "#fb923c", this.root, 0);
  }

  async start() {
    document.body.append(this.root);
    document.addEventListener("keydown", this.onKey, true);
    this.unlisten.push(
      await onEvent<boolean>(TRY_EVENTS.shown, (shown) => this.tryShown(shown)),
      await onEvent<string>(TRY_EVENTS.answered, (d) => this.tryAnswered(d)),
    );
    this.enter(this.flow.step);
  }

  // ── Mochi ───────────────────────────────────────────────────────────────────

  /** What Mochi says, typed in letter by letter. */
  private say(text: string) {
    if (this.typing !== null) window.clearInterval(this.typing);
    this.line.textContent = "";
    this.line.title = text;
    const letters = [...text];
    let i = 0;
    this.typing = window.setInterval(() => {
      i = Math.min(letters.length, i + 2);
      this.line.textContent = letters.slice(0, i).join("");
      if (i >= letters.length && this.typing !== null) {
        window.clearInterval(this.typing);
        this.typing = null;
      }
    }, 22);
  }

  private emote(e: BotEmoteName, duration?: number) {
    this.engine.triggerEmote(e, duration);
  }

  private state(s: BotStateName) {
    this.engine.setState(s, true);
  }

  /** Where Mochi stands: asleep in the island, dropping out of it, or in the middle. */
  private place(where: "island" | "middle" | "drop" | "small") {
    this.hero.dataset.at = where;
  }

  // ── Moving between pages ───────────────────────────────────────────────────

  private go(next: Step | null, remember = true) {
    if (!next) return this.finish();
    this.leave();
    this.flow.go(next, remember);
    this.enter(next);
  }

  /** Whatever page we leave, its things go: the pretend card, the page's timers. */
  private leave() {
    this.epoch++;
    if (this.flow.step === "hooks") void emitToWindow(ISLAND, TRY_EVENTS.clear);
  }

  private back() {
    if (!this.flow.canGoBack) return;
    Sound.play("blip");
    this.leave();
    const step = this.flow.back();
    if (step) this.enter(step);
  }

  private skip() {
    Sound.play("blip");
    this.go(this.flow.skip());
  }

  private enter(step: Step) {
    void Bridge.onboardingSaveStep(step);
    clear(this.controls);
    this.root.dataset.step = step;
    this.drawFoot();
    this.drawStage();
    const e = this.epoch;
    const alive = () => this.epoch === e && open === this;
    switch (step) {
      case "wake": return void this.wake(alive);
      case "agents": return void this.agents(alive);
      case "hooks": return this.hooks(alive);
      case "pills": return this.pills();
      case "services": return this.services();
      case "done": return void this.done(alive);
    }
  }

  private drawFoot() {
    clear(this.foot);
    const back = h("button", {
      class: "onb-ghost",
      text: `‹ ${t("Back")}`,
      title: "Ctrl+[",
      onclick: () => this.back(),
    }) as HTMLButtonElement;
    back.disabled = !this.flow.canGoBack;
    const dots = h("div", { class: "onb-dots" });
    const shown: Step[] = ["wake", "agents", "hooks", "pills", "services", "done"];
    for (const s of shown) dots.append(h("i", { class: s === this.flow.step ? "on" : "" }));
    this.foot.append(back, dots);
    if (this.flow.step !== "done") {
      this.foot.append(h("button", { class: "onb-ghost", text: t("Skip"), onclick: () => this.skip() }));
    } else {
      this.foot.append(h("span", { class: "onb-ghost-space" }));
    }
  }

  /** The troupe at the bottom: the main Mochi, then the pills chosen. */
  private drawStage() {
    const ids = this.flow.step === "pills" || this.flow.step === "services" || this.flow.step === "done"
      ? this.flow.chosenPills : [];
    const key = ids.join(",");
    if (key === this.stageKey && this.stageCanvas.isConnected) return;
    this.stageKey = key;
    const canvas = h("canvas", { class: "onb-stage" }) as HTMLCanvasElement;
    const cast: MochiSpec[] = ids.map((id, i) => ({
      color: pillDefinition(id)?.color ?? "#F5F6F8",
      size: 46,
      start: ids.length <= 1 ? 0.5 : i / (ids.length - 1),
    }));
    if (cast.length > 0) troupe(canvas, cast, Math.min(560, 140 * cast.length));
    this.stageCanvas.replaceWith(canvas);
    this.stageCanvas = canvas;
  }

  private button(label: string, kind: "primary" | "plain", onClick: () => void): HTMLButtonElement {
    return h("button", { class: kind === "primary" ? "onb-btn primary" : "onb-btn", text: label, onclick: onClick }) as HTMLButtonElement;
  }

  // ── Screen 1: Mochi wakes up, and your name ─────────────────────────────────

  private async wake(alive: () => boolean) {
    if (this.opts.resume || this.opts.replay) {
      this.place("middle");
    } else {
      this.place("island");
      this.state("sleeping");
      await sleep(900);
      if (!alive()) return;
      this.state("idle");
      await sleep(700);
      if (!alive()) return;
      this.place("drop");
      Sound.play("pop");
      await sleep(900);
      if (!alive()) return;
      this.engine.squash();
      this.place("middle");
    }
    this.say(this.opts.resume ? t("Coucou again! Let's pick up where we left off.") : t("Coucou! I'm Mochi. I'm going to live in your island, at the top of the screen."));
    this.engine.greet();
    await sleep(1600);
    if (!alive()) return;
    this.say(t("What should I call you? Leave it empty and I'll just say « you »."));
    const input = h("input", {
      class: "onb-name",
      type: "text",
      placeholder: t("you"),
      maxlength: "40",
      spellcheck: "false",
      autocomplete: "off",
      value: this.flow.name,
    }) as HTMLInputElement;
    const go = this.button(t("Let's go"), "primary", () => void this.confirmName(input.value, alive));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void this.confirmName(input.value, alive);
    });
    this.controls.append(h("div", { class: "onb-row" }, input, go));
    input.focus();
  }

  private async confirmName(value: string, alive: () => boolean) {
    if (!alive()) return;
    this.epoch++;
    clear(this.controls);
    const kept = (await Bridge.onboardingSetName(value)) ?? value.trim();
    this.flow.name = kept;
    if (kept) {
      this.emote("love", 2.2);
      Sound.play("love");
      this.say(t("Nice to meet you, {0}!", { 0: kept }));
    } else {
      this.emote("wink");
      Sound.play("wink");
      this.say(t("Okay, you. Let's go!"));
    }
    await sleep(1700);
    if (open === this && this.flow.step === "wake") this.go("agents");
  }

  // ── Screen 2: the agents on this PC ─────────────────────────────────────────

  private async agents(alive: () => boolean) {
    this.place("middle");
    this.state("thinking");
    this.say(t("Let me see which agents live on your PC…"));
    const [list] = await Promise.all([Bridge.onboardingAgents(), sleep(1200)]);
    if (!alive()) return;
    const agents = list ?? [];
    // back here: the choices made stay
    const keep = this.flow.agents.length > 0 ? new Set(this.flow.chosenAgents) : null;
    this.flow.setAgents(agents);
    if (keep) this.flow.chosenAgents = new Set([...keep].filter((id) => agents.some((a) => a.id === id)));
    const grid = h("div", { class: "onb-agents" });
    this.controls.append(grid);
    for (const agent of agents) {
      if (!alive()) return;
      grid.append(this.agentChip(agent));
      Sound.play(agent.installed ? "pop" : "tick");
      if (agent.installed) this.emote("surprised", 0.45);
      await sleep(160);
    }
    if (!alive()) return;
    this.state("idle");
    if (agents.some((a) => a.found)) {
      this.engine.squash();
      this.emote("wink", 1.2);
      this.say(t("Here are the agents I found. Which ones should I watch?"));
    } else {
      this.state("dizzy");
      this.say(t("I didn't find any. No problem: I'll spot them when you install one."));
      window.setTimeout(() => alive() && this.state("idle"), 1200);
    }
    this.controls.append(h("div", { class: "onb-row" }, this.button(t("Next"), "primary", () => this.go(this.flow.next()))));
  }

  private agentChip(agent: OnboardingAgent): HTMLElement {
    const status = h("span", { class: "onb-chip-sub" });
    const chip = h("button", { class: "onb-chip", style: `--c:${agentColor(agent.id)}` },
      h("i", { class: "onb-orb" }),
      h("span", { class: "onb-chip-text" }, h("span", { class: "onb-chip-name", text: agent.name }), status),
    );
    const draw = () => {
      chip.classList.toggle("on", this.flow.chosenAgents.has(agent.id));
      chip.classList.toggle("absent", !agent.found);
      chip.setAttribute("aria-pressed", String(this.flow.chosenAgents.has(agent.id)));
      status.textContent = !agent.found ? t("not installed") : agent.installed ? t("plugged in") : t("not plugged in");
    };
    chip.addEventListener("click", () => {
      const on = this.flow.toggleAgent(agent.id);
      if (on) {
        this.engine.squash();
        Sound.play("pop");
        // not on this PC: say what picking it means
        if (!agent.found) this.say(t("{name} isn't on your PC yet. I'll get ready for it: once you install it, it shows up in the island.", { name: agent.name }));
      } else {
        this.emote("surprised", 0.6);
        Sound.play("blip");
      }
      draw();
    });
    draw();
    return chip;
  }

  // ── Screen 3: plug them in (the exact diff first), then try it ──────────────

  private hooks(alive: () => boolean) {
    this.place("small");
    this.hookError = "";
    const toPlug = this.flow.toPlug();
    if (toPlug.length === 0) {
      // already plugged in: straight to the « try it »; say which, they may not remember
      const names = this.flow.watched().map((a) => a.name).join(", ");
      void this.crownAndTry(t("Already plugged in: {names}. Here's what it looks like when one asks you something. Try it: click Allow in the island.", { names }), alive);
      return;
    }
    this.hookPhase = "choose";
    this.say(t("To see your sessions and let you approve from here, I add a few lines to these files. Exactly these."));
    this.drawHooks(alive);
  }

  private drawHooks(alive: () => boolean) {
    clear(this.controls);
    const list = h("div", { class: "onb-plug-list" });
    for (const agent of this.flow.toPlug()) {
      list.append(h("div", { class: "onb-plug", style: `--c:${agentColor(agent.id)}` },
        h("i", { class: "onb-orb" }),
        h("span", { class: "onb-chip-name", text: agent.name }),
        h("span", { class: "onb-chip-sub", text: agent.found ? t("works now") : t("once installed") }),
        h("span", { class: "onb-path", text: agent.path.split("\n")[0] }),
      ));
    }
    this.controls.append(
      list,
      h("div", { class: "onb-hint", text: t("For each one, Coucou adds a small file to its settings. It only tells Coucou what the agent is doing: it never touches your code and sends nothing online. You can remove it anytime in Settings › Agents.") }),
    );
    if (this.hookError) this.controls.append(h("div", { class: "onb-error", text: this.hookError }));
    this.controls.append(h("div", { class: "onb-row" },
      this.button(t("See exactly what changes"), "primary", () => void this.review(alive)),
      this.button(t("Later"), "plain", () => this.go("pills")),
    ));
  }

  /** The exact change for every agent, read now; "Plug in" writes only these. */
  private async review(alive: () => boolean) {
    const plans: { agent: OnboardingAgent; diff: string; backup: string; fingerprint: string }[] = [];
    const failed: string[] = [];
    for (const agent of this.flow.toPlug()) {
      try {
        if (agent.id === "claude") {
          const p = await Bridge.hooksPreview(true);
          plans.push({ agent, diff: p.diff, backup: p.backup, fingerprint: p.fingerprint });
        } else {
          const p = await Bridge.agentHooksPreview(agent.id, true);
          plans.push({ agent, diff: p.diff, backup: p.backup, fingerprint: p.fingerprint });
        }
      } catch (err) {
        // an unreadable or unexpected config stops here rather than being written over
        failed.push(`${agent.path.split("\n")[0]} (${String(err).replace(/^Error:\s*/, "")})`);
      }
    }
    if (!alive()) return;
    this.hookPhase = "review";
    clear(this.controls);
    const box = h("div", { class: "onb-review" });
    for (const p of plans) {
      box.append(
        h("div", { class: "onb-review-head", style: `--c:${agentColor(p.agent.id)}` },
          h("i", { class: "onb-orb" }),
          h("span", { class: "onb-chip-name", text: p.agent.name }),
          h("span", { class: "onb-path", text: p.agent.path.split("\n").join(" · ") }),
        ),
        renderDiff(p.diff),
        h("div", { class: "onb-path", text: p.backup ? t("Backup → {path}", { path: p.backup.split("\n").join(", ") }) : t("No existing file — nothing to back up.") }),
      );
    }
    this.controls.append(box);
    if (failed.length > 0) {
      this.controls.append(h("div", { class: "onb-error", text: t("Couldn't write {0}. Nothing changed there; you can do it later in Settings › Agents.", { 0: failed.join(", ") }) }));
    }
    const plug = this.button(t("Plug in"), "primary", () => void this.plugIn(plans, failed, alive));
    plug.disabled = plans.length === 0;
    this.controls.append(h("div", { class: "onb-row" },
      plug,
      this.button(t("Back"), "plain", () => {
        this.hookPhase = "choose";
        this.drawHooks(alive);
      }),
      this.button(t("Later"), "plain", () => this.go("pills")),
    ));
    box.scrollTop = 0;
  }

  /** « Plug in »: the click that writes, each file only if it still matches what was shown. */
  private async plugIn(
    plans: { agent: OnboardingAgent; fingerprint: string }[],
    failedBefore: string[],
    alive: () => boolean,
  ) {
    if (this.hookPhase !== "review") return;
    this.hookPhase = "choose";
    const failed = [...failedBefore];
    for (const { agent, fingerprint } of plans) {
      try {
        if (agent.id === "claude") await Bridge.hooksApply(true, fingerprint);
        else await Bridge.agentHooksApply(agent.id, true, fingerprint);
        this.flow.markInstalled(agent.id);
      } catch (err) {
        failed.push(`${agent.path.split("\n")[0]} (${String(err).replace(/^Error:\s*/, "")})`);
      }
    }
    if (!alive()) return;
    this.hookError = failed.length > 0
      ? t("Couldn't write {0}. Nothing changed there; you can do it later in Settings › Agents.", { 0: failed.join(", ") })
      : "";
    if (this.flow.watched().some((a) => a.installed)) {
      void this.crownAndTry(t("Plugged in! Here's what it looks like when an agent asks you something. Try it: click Allow in the island."), alive);
    } else {
      this.emote("annoyed", 1.2);
      Sound.play("error");
      this.drawHooks(alive);
    }
  }

  /** Plugged in: Mochi puts his crown on, and a request comes down in the real island. */
  private async crownAndTry(line: string, alive: () => boolean) {
    this.hookPhase = "trying";
    clear(this.controls);
    this.engine.setOutfit("crown", true);
    this.emote("proud", 1.4);
    Sound.play("proud");
    this.say(line);
    if (this.hookError) this.controls.append(h("div", { class: "onb-error", text: this.hookError }));
    this.controls.append(h("div", { class: "onb-row" }, this.button(t("Next"), "primary", () => this.go("pills"))));
    await sleep(1300);
    if (!alive()) return;
    void emitToWindow(ISLAND, TRY_EVENTS.show);
  }

  /** The island says whether the card came up: not over a real request. */
  private tryShown(shown: boolean) {
    if (this.flow.step !== "hooks" || this.hookPhase !== "trying" || shown) return;
    this.hookPhase = "done";
    this.say(t("Perfect. Next time it'll be a real request from your agent, right here."));
  }

  private tryAnswered(decision: string) {
    if (this.flow.step !== "hooks" || this.hookPhase !== "trying") return;
    this.hookPhase = "done";
    if (decision === "deny") {
      this.emote("wink", 1.4);
      Sound.play("wink");
      this.say(t("Deny works too. You decide, always."));
    } else {
      this.engine.squash();
      this.emote("proud", 1.8);
      Sound.play("approve");
      this.say(t("Perfect. Next time it'll be a real request from your agent, right here."));
    }
  }

  // ── Screen 4: the pills next to Mochi ───────────────────────────────────────

  private pills() {
    this.place("small");
    this.engine.setOutfit("none", false);
    this.say(t("Pick up to four pills to show next to Mochi in the island. You can change them anytime."));
    const grid = h("div", { class: "onb-pills" });
    const count = h("span", { class: "onb-count" });
    const draw = () => {
      clear(grid);
      for (const id of this.flow.offered) {
        const def = pillDefinition(id);
        if (!def) continue;
        const on = this.flow.chosenPills.includes(id);
        grid.append(h("button", {
          class: on ? "onb-pill on" : "onb-pill",
          style: `--c:${def.color}`,
          "aria-pressed": String(on),
          onclick: () => {
            const did = this.flow.togglePill(id);
            if (did === "full") {
              // full: Mochi shakes his head
              this.emote("annoyed", 0.8);
              Sound.play("error");
              return;
            }
            if (did === "added") {
              this.engine.squash();
              Sound.play("pop");
            } else {
              this.emote("surprised", 0.5);
              Sound.play("blip");
            }
            draw();
            this.drawStage();
          },
        }, h("i", { class: "onb-orb" }), h("span", { text: def.name })));
      }
      count.textContent = `${this.flow.chosenPills.length}/4`;
    };
    draw();
    this.controls.append(grid, h("div", { class: "onb-row" },
      this.button(t("Next"), "primary", () => void this.confirmPills()),
      count,
    ));
  }

  private async confirmPills() {
    await this.host.setDeclared(this.flow.declared(this.host.settings().activeIntegrations));
    this.go(this.flow.next());
  }

  // ── Screen 5: the keys the chosen pills need ────────────────────────────────

  private services() {
    this.place("small");
    this.say(t("A few of your pills need a key. Paste it and I'll tell you when something happens."));
    const list = h("div", { class: "onb-services" });
    const services = this.flow.servicesToConnect();
    for (const service of services) list.append(this.serviceRow(service));
    this.controls.append(
      list,
      h("div", { class: "onb-hint", text: t("Your keys stay in the {store}, nowhere else.", { store: KEY_STORE }) }),
      h("div", { class: "onb-row" }, this.button(t("Next"), "primary", () => this.go(this.flow.next()))),
    );
    // Already there: said at once.
    for (const service of services) {
      void Promise.all(service.fields.map((f) => Bridge.secretPresent(f.key))).then((present) => {
        if (present.every(Boolean) && !this.connected.has(service.pill)) {
          this.connected.add(service.pill);
          list.querySelector(`[data-pill="${service.pill}"]`)?.classList.add("connected");
        }
      });
    }
  }

  private serviceRow(service: Service): HTMLElement {
    const def = pillDefinition(service.pill);
    const name = def?.name ?? service.pill;
    const row = h("div", { class: "onb-service", "data-pill": service.pill, style: `--c:${def?.color ?? "#F5F6F8"}` });
    if (this.connected.has(service.pill)) row.classList.add("connected");
    const inputs = service.fields.map((f) => {
      const input = h("input", {
        type: f.secret ? "password" : "text",
        placeholder: f.placeholder,
        autocomplete: "off",
        spellcheck: "false",
        value: this.drafts[f.key] ?? "",
      }) as HTMLInputElement;
      input.addEventListener("input", () => (this.drafts[f.key] = input.value));
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") void connect();
      });
      return input;
    });
    const connectBtn = this.button(t("Connect"), "primary", () => void connect());
    const connect = async () => {
      const values = serviceValues(service, this.drafts);
      if (!values) {
        this.emote("annoyed", 0.8);
        Sound.play("error");
        return;
      }
      connectBtn.disabled = true;
      try {
        for (const [i, f] of service.fields.entries()) {
          await Bridge.secretSet(f.key, values[i]);
          delete this.drafts[f.key];
          inputs[i].value = "";
        }
        this.connected.add(service.pill);
        row.classList.add("connected");
        this.emote("proud", 1.4);
        Sound.play("proud");
        this.say(t("{0} is connected!", { 0: name }));
      } catch (err) {
        this.emote("annoyed", 0.8);
        Sound.play("error");
        this.say(t("Could not write: {error}", { error: String(err).replace(/^Error:\s*/, "") }));
      } finally {
        connectBtn.disabled = false;
      }
    };
    row.append(
      h("div", { class: "onb-service-head" },
        h("i", { class: "onb-orb" }),
        h("span", { class: "onb-chip-name", text: name }),
        h("span", { class: "onb-service-ok", text: `✓ ${t("Connected")}` }),
        ...(service.url ? [h("button", {
          class: "onb-link",
          text: `${t("Get a key")} ↗`,
          onclick: () => void Bridge.openUrl(service.url!),
        })] : []),
      ),
      h("div", { class: "onb-row" }, ...inputs, connectBtn),
    );
    return row;
  }

  // ── The end: the troupe is ready ────────────────────────────────────────────

  private async done(alive: () => boolean) {
    this.place("middle");
    this.engine.setOutfit("none", false);
    this.say(t("We're ready, {name}. I'm heading back up to the island.", { name: this.flow.callName(t("you")) }));
    await sleep(1100);
    if (!alive()) return;
    this.emote("happy", 1.6);
    Sound.play("proud");
    this.controls.append(
      h("div", { class: "onb-hint", text: this.opts.replay
        ? t("Nothing new was turned on, nothing was taken away. See you in the island.")
        : t("Your troupe lives in the island now. You can go through all this again any time in Settings → General.") }),
      h("div", { class: "onb-row" }, this.button(t("Open Coucou"), "primary", () => this.finish())),
    );
  }

  // ── Closing ─────────────────────────────────────────────────────────────────

  private finish() {
    this.close(true);
  }

  /** Finished (or a replay closed): never offered on its own again. Closed
   *  halfway, a first one is offered once more at the next launch. */
  private close(finished: boolean) {
    this.leave();
    if (finished) void Bridge.onboardingFinish();
    if (this.typing !== null) window.clearInterval(this.typing);
    document.removeEventListener("keydown", this.onKey, true);
    for (const off of this.unlisten) off();
    this.root.classList.add("leaving");
    this.place("island");
    window.setTimeout(() => this.root.remove(), 420);
    open = null;
    if (finished) this.host.finished();
  }
}
