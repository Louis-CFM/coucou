// Settings → Integrations → WhatsApp (experimental) — a port of WhatsAppSettingsSection
// (WhatsAppViews.swift). Off until turned on. "Install WhatsApp" downloads GOWA from its GitHub
// releases on that click only; the QR to link WhatsApp shows right here. The gateway's address and
// credential go to the credential store through Rust, which never hands the credential back.

import { Bridge, onEvent } from "../core/bridge";
import {
  DEFAULT_PORT, DEFAULT_URLS, WHATSAPP_GREEN, WHATSAPP_ID, installError, installStepLabel, isInstalling, linkColor,
  linkLabel, showsLinkState, testResultLabel, webhookLine, type WaSettingsView,
} from "../core/whatsapp";
import { h, svg } from "../views/dom";
import { t } from "../i18n/i18n";
import { dropdownSelect } from "../views/dropdown";
import { brandLogoBadge } from "./integration-logos";

type Toggle = (on: boolean, onChange: (v: boolean) => void) => HTMLElement;

export interface WhatsAppSettingsHost {
  toggle: Toggle;
  /** Whether the WhatsApp pill is among the active ones. */
  pillActive(): boolean;
  /** Turns the pill on (when a slot is free) or off, and saves. */
  setPill(on: boolean): void;
  /** How many pills may be active. */
  maxPills: number;
  /** Optional callback to sync UI when declared pill slots change externally. */
  registerSync?: (sync: () => void) => void;
}

const CHEVRON_DOWN_ICON = "M6 9l6 6 6-6";
const SHIELD_ICON =
  "M12 3l7 3v5c0 4.8-3 9.1-7 10.5C8 20.1 5 15.8 5 11V6l7-3Z";
const CHECK_ICON = "M5 13l4 4L19 7";

/** Renders the redesigned WhatsApp (experimental) section within the Integrations page. */
export function whatsappSection(host: WhatsAppSettingsHost): HTMLElement {
  let view: WaSettingsView | null = null;
  let showAdvanced = false;
  /** The advanced fields are filled from Rust once, then left to the user while they type. */
  let fieldsFilled = false;
  let testing = false;
  let testResult = "";
  let lastInstall = "";

  // ── Built once ──
  const headerBadgeDot = h("i", { class: "dot" });
  const headerBadgeText = h("span", {});
  const headerBadge = h("span", { class: "wa-header-status" }, headerBadgeDot, headerBadgeText);
  headerBadge.hidden = true;

  const enableSwitch = host.toggle(false, (on) => void setEnabled(on));
  const muteSwitch = host.toggle(true, (on) => void setOptions({ muteGroups: on }));
  const readSwitch = host.toggle(true, (on) => void setOptions({ markReadOnOpen: on }));

  const body = h("div", { class: "wa-body" });
  const dynamic = h("div", { class: "wa-dynamic" });
  const ignoredList = h("div", { class: "wa-ignored-list" });
  const ignoreInput = h("input", {
    type: "text",
    class: "wa-input",
    placeholder: t("Phone number or chat id to ignore"),
    autocomplete: "off",
    spellcheck: "false",
  }) as HTMLInputElement;
  const addBtn = h("button", { type: "button", class: "wa-btn", text: t("Add") });

  // Advanced collapsible panel
  const advancedChevron = h("span", { class: "integration-chevron", "aria-hidden": "true" }, svg(CHEVRON_DOWN_ICON, 12, { stroke: 2 }));
  const advancedBtn = h(
    "button",
    {
      type: "button",
      class: "wa-advanced-toggle",
      "aria-expanded": "false",
    },
    h("span", { text: t("Advanced: your own gateway") }),
    advancedChevron,
  ) as HTMLButtonElement;
  const advanced = h("div", { class: "wa-advanced-drawer" });
  const gatewaySelect = dropdownSelect([
    ["gowa", "GOWA"],
    ["openwa", "OpenWA"],
  ], "gowa");
  const urlInput = h("input", {
    type: "text",
    class: "wa-input",
    autocomplete: "off",
    spellcheck: "false",
  }) as HTMLInputElement;
  const credentialInput = h("input", {
    type: "password",
    class: "wa-input",
    autocomplete: "off",
    spellcheck: "false",
  }) as HTMLInputElement;
  const credentialRemove = h("button", { type: "button", class: "wa-btn danger", text: t("Remove") });
  let autoStart = false;
  const autoStartSwitch = host.toggle(false, (on) => {
    autoStart = on;
    drawAdvanced();
  });
  const pathInput = h("input", {
    type: "text",
    class: "wa-input",
    placeholder: t("Path to the GOWA binary (whatsapp)"),
    autocomplete: "off",
    spellcheck: "false",
  }) as HTMLInputElement;
  const autoStartHint = h("div", { class: "wa-field-hint" });
  const autoStartBlock = h("div", { class: "wa-autostart-block" });
  const portInput = h("input", {
    type: "number",
    class: "wa-input wa-port-input",
    min: "1024",
    max: "65535",
  }) as HTMLInputElement;
  const saveBtn = h("button", { type: "button", class: "wa-btn primary", text: t("Save WhatsApp") });
  const testBtn = h("button", { type: "button", class: "wa-btn", text: t("Test connection") }) as HTMLButtonElement;
  const testNote = h("div", { class: "wa-test-note" });
  const saveNote = h("div", { class: "wa-save-note" });

  const switchState = (el: HTMLElement, on: boolean) => {
    el.classList.toggle("on", on);
    el.setAttribute("aria-pressed", String(on));
  };

  async function setOptions(change: Partial<{ enabled: boolean; muteGroups: boolean; markReadOnOpen: boolean }>) {
    const p = view?.prefs;
    if (!p) return;
    const next = { enabled: p.enabled, muteGroups: p.muteGroups, markReadOnOpen: p.markReadOnOpen, ...change };
    try {
      await Bridge.whatsappSetOptions(next.enabled, next.muteGroups, next.markReadOnOpen);
    } catch {
      // The next report puts the switches back as they are.
    }
  }

  /** WhatsAppController.setEnabled: on also makes room for its pill when a slot is free. */
  async function setEnabled(on: boolean) {
    await setOptions({ enabled: on });
    host.setPill(on);
    draw();
  }

  function addIgnored() {
    const raw = (ignoreInput.value ?? "").trim();
    if (!raw) return;
    ignoreInput.value = "";
    void Bridge.whatsappIgnore(raw);
  }
  addBtn.addEventListener("click", addIgnored);
  ignoreInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") addIgnored();
  });

  advancedBtn.addEventListener("click", () => {
    showAdvanced = !showAdvanced;
    drawAdvanced();
  });

  gatewaySelect.addEventListener("change", () => {
    const kind = gatewaySelect.value as "gowa" | "openwa";
    const other = kind === "gowa" ? DEFAULT_URLS.openwa : DEFAULT_URLS.gowa;
    // Still on the other gateway's default address: follow the switch.
    if ((urlInput.value ?? "").trim() === other) urlInput.value = "";
    drawAdvanced();
  });

  async function saveGateway(credential: string | null) {
    const port = Number(portInput.value);
    saveNote.replaceChildren();
    try {
      await Bridge.whatsappSaveGateway({
        gateway: gatewaySelect.value === "openwa" ? "openwa" : "gowa",
        url: (urlInput.value ?? "").trim(),
        credential,
        port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : (view?.prefs.port ?? DEFAULT_PORT),
        autoStart,
        gowaPath: (pathInput.value ?? "").trim(),
      });
      credentialInput.value = "";
      return true;
    } catch (err) {
      saveNote.append(h("div", { class: "wa-banner err", text: t("Could not save: {error}", { error: String(err) }) }));
      return false;
    }
  }

  saveBtn.addEventListener("click", () => {
    const typed = (credentialInput.value ?? "").trim();
    void saveGateway(typed ? typed : null);
  });
  credentialRemove.addEventListener("click", () => void saveGateway(""));
  testBtn.addEventListener("click", async () => {
    const typed = (credentialInput.value ?? "").trim();
    if (!(await saveGateway(typed ? typed : null))) return;
    testing = true;
    testResult = "";
    drawAdvanced();
    const result = await Bridge.whatsappTest();
    testing = false;
    testResult = result ? testResultLabel(result) : "";
    drawAdvanced();
  });

  // ── Drawn from each report ──

  function drawAdvanced() {
    const v = view;
    advanced.style.display = showAdvanced ? "" : "none";
    advancedBtn.classList.toggle("is-open", showAdvanced);
    advancedBtn.setAttribute("aria-expanded", String(showAdvanced));
    if (!v) return;
    const kind = gatewaySelect.value === "openwa" ? "openwa" : "gowa";
    urlInput.placeholder = DEFAULT_URLS[kind];
    credentialInput.placeholder = v.hasCredential
      ? `••••••••  ${t("(stored)")}`
      : kind === "gowa" ? t("Basic auth  (user:password, if set)") : t("API key  (owa_k1_…)");
    credentialRemove.style.display = v.hasCredential ? "" : "none";
    switchState(autoStartSwitch, autoStart);
    autoStartBlock.replaceChildren();
    if (kind === "gowa") {
      autoStartBlock.append(
        h(
          "div",
          { class: "wa-adv-row wa-adv-toggle" },
          h("span", { class: "wa-adv-label", text: t("Start GOWA automatically") }),
          autoStartSwitch,
        ),
      );
      if (autoStart) {
        autoStartHint.textContent = t(
          "Coucou runs it on this computer only (127.0.0.1, the URL’s port), without downloading media, and stops it when Coucou quits. Its WhatsApp session stays in {path}.",
          { path: v.gowaDir },
        );
        autoStartBlock.append(
          h("div", { class: "wa-adv-row" }, h("span", { class: "wa-adv-label" }), pathInput),
          h("div", { class: "wa-adv-row" }, h("span", { class: "wa-adv-label" }), autoStartHint),
        );
      }
    }
    testBtn.disabled = testing;
    testNote.textContent = testing ? "…" : testResult;
    testNote.hidden = !testing && !testResult;
  }

  function fillFields(v: WaSettingsView) {
    gatewaySelect.value = v.prefs.gateway;
    urlInput.value = v.url;
    portInput.value = String(v.prefs.port);
    autoStart = v.prefs.autoStart;
    pathInput.value = v.prefs.gowaPath;
    fieldsFilled = true;
  }

  function installBlock(v: WaSettingsView): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (isInstalling(v.install)) {
      out.push(
        h(
          "div",
          { class: "wa-card-panel wa-install-progress" },
          h("span", { class: "wa-spinner", "aria-hidden": "true" }),
          h("span", { class: "wa-install-msg", text: installStepLabel(v.install) }),
        ),
      );
      return out;
    }
    if (v.installed) {
      const update = h("button", { type: "button", class: "wa-btn", text: t("Update"), onclick: () => void Bridge.whatsappInstall() });
      const text = v.prefs.gowaVersion
        ? t("Gateway GOWA {version} installed, started by Coucou", { version: v.prefs.gowaVersion })
        : t("Your GOWA gateway is set up");
      out.push(
        h(
          "div",
          { class: "wa-card-panel wa-gateway-ready" },
          h("span", { class: "wa-check-badge", "aria-hidden": "true" }, svg(CHECK_ICON, 12, { stroke: 2.3 })),
          h("span", { class: "wa-gateway-text", text }),
          update,
        ),
      );
    } else {
      out.push(
        h(
          "div",
          { class: "wa-card-panel wa-gateway-setup" },
          h(
            "div",
            { class: "wa-gateway-copy" },
            h("div", {
              class: "wa-field-hint",
              text: t("Coucou downloads GOWA, the open-source gateway, from its GitHub page (about 15 MB, once), checks it and starts it. Then scan the QR code with your phone. No command line needed."),
            }),
          ),
          h("button", {
            type: "button",
            class: "wa-btn primary",
            text: t("Install WhatsApp"),
            onclick: () => void Bridge.whatsappInstall(),
          }),
        ),
      );
    }
    const failed = installError(v.install);
    if (failed) out.push(h("div", { class: "wa-banner err", text: failed }));
    return out;
  }

  function linkState(v: WaSettingsView): HTMLElement[] {
    const out: HTMLElement[] = [];
    const text = v.link.state === "connected" && v.me ? t("Connected as {number}", { number: v.me }) : linkLabel(v.link);
    const panelChildren: HTMLElement[] = [
      h(
        "div",
        { class: "wa-link-head" },
        h("i", { class: "dot", style: `background:${linkColor(v.link)}` }),
        h("span", { class: "wa-link-title", text }),
      ),
    ];
    if (v.link.state === "connected") {
      panelChildren.push(h("div", { class: "wa-link-sub", text: webhookLine(v.webhook) }));
    }
    if (v.link.state === "needsQr") {
      if (v.qr) {
        panelChildren.push(
          h(
            "div",
            { class: "wa-qr-panel" },
            h(
              "div",
              { class: "wa-qr-frame" },
              h("img", {
                class: "qr",
                src: v.qr,
                width: "168",
                height: "168",
                alt: "",
                style: "width:168px;height:168px;image-rendering:pixelated",
              }),
            ),
            h("div", {
              class: "wa-qr-instructions",
              text: t("On your phone: WhatsApp › Settings › Linked devices › Link a device, then scan this code."),
            }),
          ),
        );
      } else {
        panelChildren.push(h("div", { class: "wa-link-sub", text: "…" }));
      }
    }
    out.push(h("div", { class: "wa-card-panel wa-link-card" }, ...panelChildren));
    return out;
  }

  function draw() {
    const v = view;
    if (!v) return;
    // Installed by Coucou just now: the fields follow what it set.
    const install = JSON.stringify(v.install);
    if (!fieldsFilled || (install !== lastInstall && v.install.step === "done")) fillFields(v);
    lastInstall = install;
    switchState(enableSwitch, v.prefs.enabled);
    switchState(muteSwitch, v.prefs.muteGroups);
    switchState(readSwitch, v.prefs.markReadOnOpen);
    body.style.display = v.prefs.enabled ? "" : "none";

    if (v.prefs.enabled && showsLinkState(v)) {
      headerBadge.hidden = false;
      headerBadgeDot.style.background = linkColor(v.link);
      headerBadgeText.textContent = v.link.state === "connected" && v.me
        ? t("Connected as {number}", { number: v.me })
        : linkLabel(v.link);
    } else {
      headerBadge.hidden = true;
    }

    const parts: HTMLElement[] = [];
    if (v.prefs.enabled && !host.pillActive()) {
      parts.push(
        h("div", {
          class: "wa-banner err",
          text: t("Turn off another pill to make room for WhatsApp ({max} at most).", { max: host.maxPills }),
        }),
      );
    }
    // One click: Coucou downloads GOWA, checks it and starts it. No command line.
    if (v.prefs.gateway === "gowa") parts.push(...installBlock(v));
    if (showsLinkState(v)) parts.push(...linkState(v));
    dynamic.replaceChildren(...parts);

    ignoredList.hidden = v.ignored.length === 0;
    ignoredList.replaceChildren(
      ...v.ignored.map((chat) =>
        h(
          "div",
          { class: "wa-ignored-row" },
          h("span", { class: "wa-ignored-name", text: chat.name }),
          h("button", {
            type: "button",
            class: "wa-btn wa-remove-btn",
            text: t("Remove"),
            onclick: () => void Bridge.whatsappUnignore(chat.id),
          }),
        ),
      ),
    );
    drawAdvanced();
  }

  advanced.append(
    h("div", { class: "wa-adv-row" }, h("span", { class: "wa-adv-label", text: t("Gateway") }), gatewaySelect),
    h("div", { class: "wa-adv-row" }, h("span", { class: "wa-adv-label" }), urlInput),
    h(
      "div",
      { class: "wa-adv-row" },
      h("span", { class: "wa-adv-label" }),
      h("div", { class: "wa-adv-cred-wrap" }, credentialInput, credentialRemove),
    ),
    autoStartBlock,
    h("div", { class: "wa-adv-row" }, h("span", { class: "wa-adv-label", text: t("Coucou’s webhook port") }), portInput),
    h("div", { class: "wa-adv-actions" }, saveBtn, testBtn),
    testNote,
    saveNote,
  );

  const prefsGroup = h(
    "div",
    { class: "wa-prefs-group" },
    h(
      "div",
      { class: "wa-toggle-row" },
      h("div", { class: "wa-row-copy" }, h("span", { class: "wa-row-title", text: t("Mute groups (unless I’m mentioned)") })),
      muteSwitch,
    ),
    h(
      "div",
      { class: "wa-toggle-row" },
      h(
        "div",
        { class: "wa-row-copy" },
        h("span", { class: "wa-row-title", text: t("Mark as read when I open a conversation") }),
        h("span", {
          class: "wa-row-desc",
          text: t("Off: marked read only when you reply. Never when a message just arrives."),
        }),
      ),
      readSwitch,
    ),
  );

  const ignoredBlock = h(
    "div",
    { class: "wa-ignored-block" },
    h("div", { class: "wa-subhead", text: t("Ignored chats") }),
    ignoredList,
    h("div", { class: "wa-ignored-add" }, ignoreInput, addBtn),
  );

  const privacyNote = h(
    "div",
    { class: "wa-privacy-note" },
    h("span", { class: "wa-privacy-icon", "aria-hidden": "true" }, svg(SHIELD_ICON, 13, { stroke: 1.8 })),
    h("span", {
      text: t("Coucou only talks to the gateway on this computer. Messages stay in memory, are never logged or saved, and are forgotten when Coucou quits. No photo or media is ever downloaded."),
    }),
  );

  const advancedWrap = h("div", { class: "wa-advanced-wrap" }, advancedBtn, advanced);

  body.append(dynamic, prefsGroup, ignoredBlock, privacyNote, advancedWrap);

  const surface = h(
    "div",
    { class: "integrations-surface wa-surface" },
    h("div", {
      class: "wa-banner warn wa-experimental-banner",
      text: t("Unofficial integration: it goes through a gateway you run on this computer. Use it on your own account only. WhatsApp may restrict accounts that abuse it."),
    }),
    h(
      "div",
      { class: "wa-toggle-row wa-master-row" },
      h(
        "div",
        { class: "wa-master-label" },
        brandLogoBadge(WHATSAPP_ID, WHATSAPP_GREEN),
        h("span", { class: "wa-row-title", text: t("Show my WhatsApp messages") }),
      ),
      enableSwitch,
    ),
    body,
  );

  const section = h(
    "div",
    { class: "integrations-group wa-group" },
    h(
      "div",
      { class: "integrations-group-header" },
      h(
        "h2",
        { class: "integrations-group-title wa-group-title" },
        h("span", { text: t("WhatsApp (experimental)") }),
      ),
      headerBadge,
    ),
    surface,
  );

  body.style.display = "none";
  advanced.style.display = "none";
  testNote.hidden = true;
  host.registerSync?.(draw);

  const apply = (v: WaSettingsView | null) => {
    if (!v) return;
    view = v;
    draw();
  };
  void Bridge.whatsappSettings().then(apply);
  let off: (() => void) | null = null;
  void onEvent<WaSettingsView>("whatsapp-settings", (v) => {
    // A section drawn again (another page, a language change) leaves this one behind.
    if (!section.isConnected && view) {
      off?.();
      return;
    }
    apply(v);
  }).then((unlisten) => {
    off = unlisten;
  });
  return section;
}
