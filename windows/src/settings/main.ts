// The Coucou window (settings.html): Flow dictation, the Notetaker and, under
// Notch, every setting of the island — the place where anything that writes to
// disk is confirmed. The window's frame and the Flow pages live in ../hub; the
// island's settings are drawn here, one Notch page at a time.

import "./settings.css";
import { Bridge, onEvent, type ShortcutsReport } from "../core/bridge";
import { CUSTOM_SERVER_KEY, providerDef } from "../core/providers";
import { DEFAULT_SETTINGS, State, type Settings } from "../core/state";
import { resolveCompanionName } from "../core/companion-identity";
import type { UpdateStatus } from "../core/update";
import { Sound } from "../core/sound";
import {
  MAX_DECLARED, availablePills, sanitizeDeclared,
} from "../core/pills";
import { h, clear } from "../views/dom";
import { startHub, type PageId } from "../hub/shell";
import { FLOW_PAGE_RENDERERS } from "../hub/pages";
import { agentsPageSections } from "./agents";
import { appearanceSection } from "./appearance";
import { CLOUD, chatSections } from "./chat";
import { generalSection } from "./general";
import { phoneSection } from "./phone";
import { coudropSettingsSection } from "./coudrop";
import { GlobalWelcomeMessages } from "../core/welcome";
import { whatsappSection } from "./whatsapp";
import { WHATSAPP_ID } from "../core/whatsapp";
import { updatesListener } from "./updates";
import { integrationsSection } from "./integrations";
import { activePillsSection, planSection } from "./pills";
import { shortcutsSection } from "./shortcuts";
import {
  isRtl, onLanguageChange, resolveLanguage, setLanguage, systemLanguages,
} from "../i18n/i18n";

let settings: Settings = { ...DEFAULT_SETTINGS };
let version = "";

const windowRoot = document.getElementById("hub")!;
/** Where the Notch page being shown draws its sections. */
let root: HTMLElement = windowRoot;
let hub: { redraw(): void; current(): PageId; show(page: PageId, targetAnchor?: string): Promise<void> } | null = null;

async function save() {
  State.settings = { ...State.settings, ...settings };
  await Bridge.saveSettings(settings);
}

/** A colour was picked for a pill's Mochi (see ./colors.ts): the island follows. */
function pickColor(next: Record<string, string>) {
  settings.pillColors = next;
  void save();
}

// ── Reusable bits ─────────────────────────────────────────────────────────────

function toggle(on: boolean, onChange: (v: boolean) => void): HTMLElement {
  const el = h("button", { class: on ? "switch on" : "switch", "aria-pressed": on, type: "button" });
  el.addEventListener("click", () => {
    const next = !el.classList.contains("on");
    el.classList.toggle("on", next);
    el.setAttribute("aria-pressed", String(next));
    Sound.resume();
    Sound.play("tick");
    onChange(next);
  });
  return el;
}

/** Shows a switch made by toggle() as on or off, without calling its onChange. */
function setSwitch(el: HTMLElement, on: boolean) {
  el.classList.toggle("on", on);
  el.setAttribute("aria-pressed", String(on));
}

// ── Agents section (implemented in ./agents.ts) ──────────────────────────────

// ── Chat section (implemented in ./chat.ts) ──────────────────────────────────

/** Redraws the local models section after a change made elsewhere (the island). */
let localRedraw: (() => void) | null = null;

// ── Integrations section ──────────────────────────────────────────────────────

const MAX_ACTIVE = MAX_DECLARED;

/** Everything that shows the declared pills, redrawn when any of them changes. */
const declaredViews: (() => void)[] = [];

function declaredChanged() {
  for (const redraw of declaredViews) redraw();
  void save();
}

/** WhatsApp (experimental), under the other integrations: its pill is turned on from its own switch. */
function whatsappSections(): HTMLElement[] {
  if (!availablePills().some((p) => p.id === WHATSAPP_ID)) return [];
  return [whatsappSection({
    toggle,
    maxPills: MAX_ACTIVE,
    pillActive: () => settings.activeIntegrations.includes(WHATSAPP_ID),
    setPill: (on) => {
      const has = settings.activeIntegrations.includes(WHATSAPP_ID);
      if (on && !has && settings.activeIntegrations.length < MAX_ACTIVE) {
        settings.activeIntegrations = [...settings.activeIntegrations, WHATSAPP_ID];
      } else if (!on && has) {
        settings.activeIntegrations = settings.activeIntegrations.filter((x) => x !== WHATSAPP_ID);
      } else {
        return;
      }
      declaredChanged();
    },
    registerSync: (sync) => {
      declaredViews.push(sync);
    },
  })];
}

// ── General section ───────────────────────────────────────────────────────────

/**
 * Puts the General fields back in line with the settings after a change made
 * elsewhere (the island's own settings change sound, volume and auto-close).
 */
let generalSync: (() => void) | null = null;
let appearanceSync: (() => void) | null = null;

// ── Shortcuts listener hook (implemented in ./shortcuts.ts) ───────────────────

// ── Language ──────────────────────────────────────────────────────────────────

/** The shortcuts section on screen, told about the events listened to once in main. */
let shortcutsListener: { report(fresh: ShortcutsReport): void; settingsChanged(): void } | null = null;

/**
 * Shows the language Settings asks for. A change redraws the window in place,
 * where it was scrolled to: nothing reloads, nothing is written.
 */
function applyLanguage() {
  setLanguage(resolveLanguage(settings.language, systemLanguages()));
}

function applyDirection() {
  document.documentElement.dir = isRtl() ? "rtl" : "ltr";
  document.title = "Coucou";
}

// ── Boot ──────────────────────────────────────────────────────────────────────

async function main() {
  const boot = await Bridge.boot();
  if (boot) {
    settings = { ...settings, ...boot.settings };
    version = boot.version;
  }
  State.settings = { ...State.settings, ...settings };
  setLanguage(resolveLanguage(settings.language, systemLanguages()));
  applyDirection();

  const resolveTarget = (raw: string | null | undefined): PageId => {
    if (!raw) return "general";
    if (raw === "claude") return "agents";
    if (raw === "api") return "chat";
    if (raw === "settings") return "general";
    if (raw === "flowsettings") return "flowsettings";
    return raw as PageId;
  };

  const initialTarget = (await Bridge.targetHubPage()) || (window.location.hash ? window.location.hash.replace(/^#/, "") : null);
  const initialPage = resolveTarget(initialTarget);
  let mountingHub = false;

  const mountHub = async () => {
    if (hub || mountingHub) return;
    mountingHub = true;
    try {
      clear(windowRoot);
      hub = await startHub(windowRoot, {
        version,
        initialPage,
        flowPages: FLOW_PAGE_RENDERERS,
        renderNotch: async (page, container) => {
          notchPage = page;
          root = container;
          await render();
        },
      });
      if (typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window) && !document.querySelector(".hub-back-to-notch")) {
        const backBtn = h("a", {
          href: "/index.html",
          class: "hub-back-to-notch",
          style: "position:fixed;bottom:18px;right:18px;background:rgba(255,255,255,0.12);color:#fff;padding:8px 14px;border-radius:999px;font:500 12px var(--font);text-decoration:none;z-index:9999;backdrop-filter:blur(12px);border:2px solid rgba(255,255,255,0.2);display:inline-flex;align-items:center;gap:6px;box-shadow:0 4px 12px rgba(0,0,0,0.5);transition:transform 0.22s cubic-bezier(0.34, 1.56, 0.64, 1), background 0.15s ease",
          text: "← Back to Notch",
        });
        backBtn.addEventListener("mouseenter", () => {
          backBtn.style.background = "rgba(255,255,255,0.22)";
          backBtn.style.transform = "scale(1.05)";
        });
        backBtn.addEventListener("mouseleave", () => {
          backBtn.style.background = "rgba(255,255,255,0.12)";
          backBtn.style.transform = "scale(1)";
        });
        backBtn.addEventListener("mousedown", () => {
          backBtn.style.transform = "scale(0.95)";
        });
        backBtn.addEventListener("mouseup", () => {
          backBtn.style.transform = "scale(1.05)";
        });
        document.body.append(backBtn);
      }
    } finally {
      mountingHub = false;
    }
  };

  await mountHub();

  const applyHash = () => {
    if (window.location.hash && hub) {
      const raw = window.location.hash.replace(/^#/, "");
      void hub.show(resolveTarget(raw));
    }
  };
  window.addEventListener("hashchange", applyHash);

  onLanguageChange(() => {
    applyDirection();
    hub?.redraw();
  });

  void onEvent<ShortcutsReport>("shortcuts-status", (fresh) => shortcutsListener?.report(fresh));
  void onEvent<UpdateStatus>("update-status", (fresh) => updatesListener?.(fresh));
  void onEvent<Settings>("settings-changed", (s) => {
    const before = `${settings.chatProvider}|${settings.ollamaUrl}|${settings.lmstudioUrl}|${settings.customUrl}`;
    const prevCompanion = resolveCompanionName(settings);
    settings = { ...settings, ...s };
    State.settings = { ...State.settings, ...settings };
    const nextCompanion = resolveCompanionName(settings);
    if (prevCompanion !== nextCompanion) {
      GlobalWelcomeMessages.invalidateForCompanionRename();
      hub?.redraw();
    }
    shortcutsListener?.settingsChanged();
    generalSync?.();
    appearanceSync?.();
    for (const redraw of declaredViews) redraw();
    const after = `${settings.chatProvider}|${settings.ollamaUrl}|${settings.lmstudioUrl}|${settings.customUrl}`;
    if (before !== after) localRedraw?.();
    applyLanguage();
  });
}

/** The Notch page being shown. */
let notchPage: PageId = "general";

/** Reads what the sections of the Notch page show and draws them. */
async function render() {
  const status = (await Bridge.hooksStatus()) ?? {
    installed: false, planRelayInstalled: false, settingsPath: "", hookPath: "", hookReady: false,
  };
  const agents = await Bridge.agentHooksList();

  const hasKey = (await Bridge.secretPresent("anthropic-api-key")) ?? false;
  const claudeRelay = !hasKey && ((await Bridge.claudeReady()) ?? false);
  const shortcutReport = await Bridge.shortcutsStatus();

  const keys = [
    "stripe-api-key", "github-token", "gitlab-url", "gitlab-token", "gitea-url", "gitea-token", "vercel-token",
    "n8n-url", "n8n-api-key", "resend-api-key", "notion-api-key", "calcom-api-key",
  ];
  const present: Record<string, boolean> = {};
  for (const k of keys) present[k] = (await Bridge.secretPresent(k)) ?? false;

  // A main pill this build can run, and no pill declared twice.
  settings = { ...settings, ...sanitizeDeclared(settings) };
  const connected: Record<string, boolean> = { ...((await Bridge.agentHooksStatus()) ?? {}) };
  for (const def of availablePills()) {
    if (def.connect.kind === "key") {
      connected[def.id] = present[def.connect.key] ?? (await Bridge.keyReady(def.connect.key)) ?? false;
    }
  }
  /** A chat provider's key was saved or removed: its pill's row says so at once. */
  const keyChanged = (key: string, on: boolean) => {
    for (const def of availablePills()) {
      if (def.connect.kind === "key" && def.connect.key === key) connected[def.id] = on;
    }
    for (const redraw of declaredViews) redraw();
  };
  const chatKeys: Record<string, boolean> = {};
  for (const def of CLOUD) {
    const key = providerDef(def.id).key!;
    chatKeys[key] = (await Bridge.secretPresent(key)) ?? false;
  }
  const customKey = (await Bridge.secretPresent(CUSTOM_SERVER_KEY)) ?? false;

  declaredViews.length = 0;
  localRedraw = null;
  shortcutsListener = null;
  generalSync = null;
  appearanceSync = null;
  clear(root);
  const sections: Partial<Record<PageId, () => HTMLElement[]>> = {
    general: () => [generalSection({
      settings,
      version,
      save,
      toggle,
      setSwitch,
      onRenamed: () => hub?.redraw(),
      onLanguageChanged: applyLanguage,
      onRegisterSync: (sync) => { generalSync = sync; },
    })],
    appearance: () => [appearanceSection(settings, save, toggle, setSwitch, () => h("div"), (sync) => { appearanceSync = sync; })],
    pills: () => [
      activePillsSection({
        settings,
        connected,
        declaredViews,
        pickColor,
        onDeclaredChange: declaredChanged,
        toggle,
        setSwitch,
      }),
      planSection({ settings, status, save, toggle }),
    ],
    agents: () => agentsPageSections({ settings, status, agents, save, toggle }),
    chat: () => chatSections({
      settings,
      hasKey,
      claudeRelay,
      chatKeys,
      customKey,
      save,
      toggle,
      onKeyChanged: keyChanged,
      onRegisterLocalSync: (redraw) => { localRedraw = redraw; },
    }),
    integrations: () => [
      integrationsSection({
        settings,
        present,
        declaredViews,
        onDeclaredChange: declaredChanged,
        onKeyChanged: keyChanged,
        toggle,
        setSwitch,
      }),
      ...whatsappSections(),
    ],
    phone: () => [phoneSection(settings.phoneLink ?? false, toggle, settings)],
    coudrop: () => [coudropSettingsSection(toggle, settings, save)],
    shortcuts: () => [shortcutsSection({
      settings,
      initialReport: shortcutReport,
      save,
      toggle,
      onRegisterListener: (l) => { shortcutsListener = l; },
    })],
  };
  root.append(...(sections[notchPage]?.() ?? []));
}

void main();
