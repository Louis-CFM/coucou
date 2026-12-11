// The onboarding's steps and choices, without the page (port of the Mac's
// OnboardingStore, OnboardingCenter.swift): where Next, Skip and Back lead,
// which agents are left to plug in, the pills (four at most) and the keys they
// need. The page is ./view.ts; Rust keeps the step and the name
// (src-tauri/src/onboarding.rs).
//
// The Mac's other screens stay there: the editors' Mochis to dress, the
// features (Flow, the Notetaker…), the Mochis and the Cloud.

import { MAX_DECLARED, availablePills, type HostOs } from "../core/pills";

/** In the order they come. The names are Rust's too (onboarding.rs). */
export const STEPS = ["wake", "agents", "hooks", "pills", "services", "done"] as const;
export type Step = (typeof STEPS)[number];

export function isStep(value: unknown): value is Step {
  return typeof value === "string" && (STEPS as readonly string[]).includes(value);
}

/** One agent as Rust found it (onboarding::FoundAgent). */
export interface OnboardingAgent {
  /** "claude", or the `--agent` name ("codex"…). */
  id: string;
  name: string;
  /** Its command or its app is on this computer. */
  found: boolean;
  /** Coucou is already plugged into it. */
  installed: boolean;
  /** The file (or files, one per line) Coucou writes. */
  path: string;
}

/** A pill that needs a key (or two) to work: where they go, and where to get them. */
export interface Service {
  pill: string;
  fields: { key: string; placeholder: string; secret: boolean }[];
  url: string | null;
}

const one = (pill: string, key: string, placeholder: string, url: string | null): Service => ({
  pill, fields: [{ key, placeholder, secret: true }], url,
});

/** Same keys as Settings → Integrations and Settings → Chat (the Credential Manager names). */
export const SERVICES: Readonly<Record<string, Service>> = Object.fromEntries(
  [
    one("integration_github", "github-token", "ghp_…", "https://github.com/settings/tokens"),
    one("integration_vercel", "vercel-token", "Token", "https://vercel.com/account/tokens"),
    one("integration_stripe", "stripe-api-key", "sk_live_…", "https://dashboard.stripe.com/apikeys"),
    one("integration_notion", "notion-api-key", "ntn_…", "https://www.notion.so/my-integrations"),
    one("integration_calcom", "calcom-api-key", "cal_…", "https://app.cal.com/settings/developer/api-keys"),
    one("integration_resend", "resend-api-key", "re_…", "https://resend.com/api-keys"),
    {
      pill: "integration_n8n",
      fields: [
        { key: "n8n-url", placeholder: "https://n8n.example.com", secret: false },
        { key: "n8n-api-key", placeholder: "API key", secret: true },
      ],
      url: null,
    },
    {
      pill: "integration_gitlab",
      fields: [
        { key: "gitlab-url", placeholder: "https://gitlab.com", secret: false },
        { key: "gitlab-token", placeholder: "glpat-…", secret: true },
      ],
      url: "https://gitlab.com/-/user_settings/personal_access_tokens",
    },
    {
      pill: "integration_gitea",
      fields: [
        { key: "gitea-url", placeholder: "https://gitea.example.com", secret: false },
        { key: "gitea-token", placeholder: "Token", secret: true },
      ],
      url: null,
    },
    one("ai_anthropic", "anthropic-api-key", "sk-ant-…", "https://console.anthropic.com/settings/keys"),
    one("ai_openai", "openai-api-key", "sk-…", "https://platform.openai.com/api-keys"),
    one("ai_google", "google-api-key", "AIza…", "https://aistudio.google.com/apikey"),
  ].map((s) => [s.pill, s]),
);

/** Pills the onboarding leaves to their own page: WhatsApp is set up and linked in Settings. */
const NOT_HERE = new Set(["integration_whatsapp"]);

/**
 * The pills you can put next to Mochi, in the catalog's order: the AI for the
 * chat and the services. Not the places you code (the main pill) nor the
 * agents (they come with their sessions), nor what is only coming soon.
 */
export function offeredPills(mainPill: string, os?: HostOs): string[] {
  return availablePills(os)
    .filter((p) => (p.category === "ai" || p.category === "service") && p.support !== "soon")
    .filter((p) => p.id !== mainPill && !NOT_HERE.has(p.id))
    .map((p) => p.id);
}

/** What `togglePill` did. */
export type PillToggle = "added" | "removed" | "full";

export interface FlowStart {
  step?: Step;
  name?: string;
  /** The pills on now, ticked to begin with. */
  pills?: string[];
  mainPill?: string;
  os?: HostOs;
}

export class OnboardingFlow {
  step: Step;
  name: string;
  agents: OnboardingAgent[] = [];
  /** The agents to watch: lit from the start only where Coucou is plugged in. */
  chosenAgents = new Set<string>();
  /** At most four, in the catalog's order. */
  chosenPills: string[];
  readonly offered: string[];
  /** The pills as they were, for Skip on their page. */
  private readonly startPills: string[];
  /** The pages seen, to come back to them. */
  private history: Step[] = [];

  constructor(start: FlowStart = {}) {
    this.step = start.step ?? "wake";
    this.name = start.name ?? "";
    this.offered = offeredPills(start.mainPill ?? "integration_claude", start.os);
    this.chosenPills = this.inOrder((start.pills ?? []).filter((id) => this.offered.includes(id))).slice(0, MAX_DECLARED);
    this.startPills = [...this.chosenPills];
  }

  /** What Mochi calls you: your name, or `fallback` ("you"). */
  callName(fallback: string): string {
    return this.name.trim() || fallback;
  }

  // ── Moving ──────────────────────────────────────────────────────────────────

  /** Back (Ctrl+[): once past the first page, to the page seen before. */
  get canGoBack(): boolean {
    return this.history.length > 0 && this.step !== "wake";
  }

  go(next: Step, remember = true) {
    if (remember && next !== this.step) this.history.push(this.step);
    this.step = next;
  }

  back(): Step | null {
    if (!this.canGoBack) return null;
    const last = this.history.pop()!;
    this.step = last;
    return last;
  }

  /** Where Next leads from the current page. */
  next(): Step | null {
    switch (this.step) {
      case "wake": return "agents";
      // nothing to plug in and nothing plugged in: no « try it » to show
      case "agents": return this.watched().length > 0 ? "hooks" : "pills";
      case "hooks": return "pills";
      case "pills": return this.servicesToConnect().length > 0 ? "services" : "done";
      case "services": return "done";
      case "done": return null;
    }
  }

  /** Skip: this page only, on to the next one (nothing on it is saved). */
  skip(): Step | null {
    // the pills stay as they are in the island
    if (this.step === "pills") this.chosenPills = [...this.startPills];
    return this.next();
  }

  // ── The agents ──────────────────────────────────────────────────────────────

  setAgents(list: OnboardingAgent[]) {
    this.agents = list;
    this.chosenAgents = new Set(list.filter((a) => a.found && a.installed).map((a) => a.id));
  }

  toggleAgent(id: string): boolean {
    if (!this.agents.some((a) => a.id === id)) return false;
    if (this.chosenAgents.has(id)) this.chosenAgents.delete(id);
    else this.chosenAgents.add(id);
    return this.chosenAgents.has(id);
  }

  /** The agents chosen, in their order. */
  watched(): OnboardingAgent[] {
    return this.agents.filter((a) => this.chosenAgents.has(a.id));
  }

  /** The chosen agents Coucou is not plugged into yet. */
  toPlug(): OnboardingAgent[] {
    return this.watched().filter((a) => !a.installed);
  }

  /** One was written: Coucou is plugged into it now. */
  markInstalled(id: string) {
    const agent = this.agents.find((a) => a.id === id);
    if (agent) agent.installed = true;
  }

  // ── The pills ───────────────────────────────────────────────────────────────

  private inOrder(ids: string[]): string[] {
    return [...new Set(ids)].sort((a, b) => this.offered.indexOf(a) - this.offered.indexOf(b));
  }

  togglePill(id: string): PillToggle | null {
    if (!this.offered.includes(id)) return null;
    if (this.chosenPills.includes(id)) {
      this.chosenPills = this.chosenPills.filter((x) => x !== id);
      return "removed";
    }
    if (this.chosenPills.length >= MAX_DECLARED) return "full";
    this.chosenPills = this.inOrder([...this.chosenPills, id]);
    return "added";
  }

  /**
   * The declared pills to save: the ones chosen here, then what was declared
   * before and is not offered on this page (WhatsApp, an agent…), as long as
   * there is room.
   */
  declared(before: string[]): string[] {
    const kept = before.filter((id) => !this.offered.includes(id));
    return [...this.chosenPills, ...kept].slice(0, MAX_DECLARED);
  }

  /** The pills chosen that need a key, in their order. */
  servicesToConnect(): Service[] {
    return this.chosenPills.flatMap((id) => (SERVICES[id] ? [SERVICES[id]] : []));
  }
}

/** The values typed for a service, or null when one of its fields is empty. */
export function serviceValues(service: Service, drafts: Record<string, string>): string[] | null {
  const values = service.fields.map((f) => (drafts[f.key] ?? "").trim());
  return values.some((v) => v.length === 0) ? null : values;
}

/** Ctrl+[ — Back, as on the Mac (⌘[). The physical key too, for layouts where [ needs AltGr. */
export function isBackShortcut(e: { ctrlKey: boolean; metaKey?: boolean; altKey?: boolean; key: string; code?: string }): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return false;
  return e.key === "[" || e.code === "BracketLeft";
}
