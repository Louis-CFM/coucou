// Settings → Integrations: External service integrations (Stripe, GitHub,
// GitLab, Gitea, Vercel, n8n, Resend, Notion, Cal.com, Spotify, Coucoudoro)
// with progressive-disclosure credential configuration, live pill slot meter,
// and synchronized notch toggle switches.

import { Bridge } from "../core/bridge";
import { resolveCompanionName } from "../core/companion-identity";
import { CoucoudoroController } from "../core/coucoudoro";
import { MAX_DECLARED, availablePills, toggleDeclared } from "../core/pills";
import type { Settings } from "../core/state";
import { N_, t } from "../i18n/i18n";
import { h, svg } from "../views/dom";
import { brandLogoBadge } from "./integration-logos";
import { KEY_STORE } from "./parts";

export interface IntegrationField {
  key: string;
  label: string;
  placeholder: string;
  secret: boolean;
}

export interface IntegrationDef {
  id: string;
  name: string;
  color: string;
  /** Credential Manager keys, in the order they are shown. */
  fields: IntegrationField[];
  /** What the key needs, shown under its fields. */
  hint?: string;
}

export interface IntegrationsContext {
  settings: Settings;
  present: Record<string, boolean>;
  declaredViews: (() => void)[];
  onDeclaredChange: () => void;
  onKeyChanged: (key: string, present: boolean) => void;
  toggle: (on: boolean, onChange: (v: boolean) => void) => HTMLElement;
  setSwitch: (el: HTMLElement, on: boolean) => void;
}

const LOCK_ICON =
  "M7 11V7a5 5 0 0 1 10 0v4M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z";
const CHEVRON_DOWN_ICON = "M6 9l6 6 6-6";

export const INTEGRATIONS: IntegrationDef[] = [
  {
    id: "integration_stripe",
    name: "Stripe",
    color: "#0570DE",
    fields: [{ key: "stripe-api-key", label: N_("Secret key"), placeholder: "sk_live_…", secret: true }],
  },
  {
    id: "integration_github",
    name: "GitHub",
    color: "#F4505E",
    fields: [{ key: "github-token", label: N_("Token"), placeholder: "ghp_…", secret: true }],
    hint: N_("Classic token with the repo scope, or fine-grained with read access to Pull requests, Commit statuses and Actions."),
  },
  {
    id: "integration_gitlab",
    name: "GitLab",
    color: "#FC6D26",
    fields: [
      { key: "gitlab-url", label: N_("Instance URL"), placeholder: "https://gitlab.com", secret: false },
      { key: "gitlab-token", label: N_("Token"), placeholder: "glpat-…", secret: true },
    ],
    hint: N_("Personal access token with read_api and read_user scopes."),
  },
  {
    id: "integration_gitea",
    name: "Gitea",
    color: "#609926",
    fields: [
      { key: "gitea-url", label: N_("Instance URL"), placeholder: "https://gitea.example.com", secret: false },
      { key: "gitea-token", label: N_("Token"), placeholder: "…", secret: true },
    ],
  },
  {
    id: "integration_vercel",
    name: "Vercel",
    color: "#7C5CFF",
    fields: [{ key: "vercel-token", label: N_("Token"), placeholder: "…", secret: true }],
  },
  {
    id: "integration_n8n",
    name: "n8n",
    color: "#F29B38",
    fields: [
      { key: "n8n-url", label: N_("Instance URL"), placeholder: "https://n8n.example.com", secret: false },
      { key: "n8n-api-key", label: N_("API key"), placeholder: "…", secret: true },
    ],
  },
  {
    id: "integration_resend",
    name: "Resend",
    color: "#22C55E",
    fields: [{ key: "resend-api-key", label: N_("API key"), placeholder: "re_…", secret: true }],
  },
  {
    id: "integration_notion",
    name: "Notion",
    color: "#8C8C8C",
    fields: [{ key: "notion-api-key", label: N_("Integration token"), placeholder: "ntn_…", secret: true }],
  },
  {
    id: "integration_calcom",
    name: "Cal.com",
    color: "#C9956A",
    fields: [{ key: "calcom-api-key", label: N_("API key"), placeholder: "cal_…", secret: true }],
  },
  { id: "integration_spotify", name: "Spotify", color: "#1DB954", fields: [] },
  { id: "integration_yandex_music", name: N_("Yandex Music"), color: "#FFEE00", fields: [] },
  {
    id: "integration_coucoudoro",
    name: "Coucoudoro",
    color: "#0EA5E9",
    fields: [],
    hint: N_("Work, then rest, on repeat, until you stop. Turn the Coucoudoro pill on to use it."),
  },
];

function clampMinutes(raw: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(1, Math.min(60, Math.round(raw)));
}

function coucoudoroSummary(): string {
  const ctrl = CoucoudoroController.shared;
  ctrl.loadConfig();
  const workMin = Math.round(ctrl.config.work / 60);
  const restMin = Math.round(ctrl.config.rest / 60);
  return `${t("Work")} ${t("{0} min", { 0: workMin })} · ${t("Rest")} ${t("{0} min", { 0: restMin })}`;
}

/**
 * Builds the Integrations section with expandable per-service configuration
 * drawers, synchronized 4-slot cap enforcement, Mochi color dots, Spotify OS
 * detection, and Coucoudoro timer duration settings.
 */
export function integrationsSection(ctx: IntegrationsContext): HTMLElement {
  const { settings, present, declaredViews, onDeclaredChange, onKeyChanged, toggle, setSwitch } = ctx;
  const openIds = new Set<string>();
  const rowUpdaters: (() => void)[] = [];

  const noteText = h("span", { class: "integrations-security-text" });
  const securityBar = h(
    "div",
    { class: "integrations-security-bar" },
    h("span", { class: "integrations-lock-icon", "aria-hidden": "true" }, svg(LOCK_ICON, 14, { stroke: 1.9 })),
    noteText,
  );

  const slotPips = Array.from({ length: MAX_DECLARED }, () => h("i", { class: "integrations-slot-pip" }));
  const slotBadge = h("span", { class: "integrations-slot-badge" });
  const slotMeter = h("div", { class: "integrations-slots-meter" }, h("span", { class: "integrations-slot-pips" }, ...slotPips), slotBadge);

  const refreshHeader = () => {
    const used = settings.activeIntegrations.length;
    const atCap = used >= MAX_DECLARED;
    const companion = resolveCompanionName(settings);
    noteText.textContent = t(
      "Pick up to {max} pills to show next to {name} — {used}/{max} in use. Keys are stored in the {store}, never on disk.",
      { max: MAX_DECLARED, name: companion, used, store: KEY_STORE },
    );
    slotBadge.textContent = t("{count}/4 slots used", { count: used });
    slotBadge.classList.toggle("is-full", atCap);
    slotPips.forEach((pip, idx) => pip.classList.toggle("on", idx < used));
  };

  let spotifyInstalled: boolean | null = null;
  const spotifyRefreshers: (() => void)[] = [];
  if (typeof Bridge.spotifyInstalled === "function") {
    void Bridge.spotifyInstalled()
      .then((ok) => {
        spotifyInstalled = ok ?? false;
        for (const fn of spotifyRefreshers) fn();
      })
      .catch(() => {
        spotifyInstalled = false;
        for (const fn of spotifyRefreshers) fn();
      });
  }

  let yandexMusicInstalled: boolean | null = null;
  const yandexMusicRefreshers: (() => void)[] = [];
  if (typeof Bridge.yandexMusicInstalled === "function") {
    void Bridge.yandexMusicInstalled()
      .then((ok) => {
        yandexMusicInstalled = ok ?? false;
        for (const fn of yandexMusicRefreshers) fn();
      })
      .catch(() => {
        yandexMusicInstalled = false;
        for (const fn of yandexMusicRefreshers) fn();
      });
  }

  const list = h("div", { class: "integrations-list" });
  const offered = new Set(availablePills().map((p) => p.id));
  let itemIdCounter = 0;

  for (const def of INTEGRATIONS.filter((d) => offered.has(d.id))) {
    const hasDrawer = def.fields.length > 0 || def.id === "integration_coucoudoro";
    const statusTextEl = h("span", { class: "integration-status-text" });
    const statusLine = h("div", { class: "integration-status-line" }, statusTextEl);

    const titleLine = h(
      "div",
      { class: "integration-title-line" },
      h("span", { class: "integration-name", text: def.name }),
    );

    const sw = toggle(settings.activeIntegrations.includes(def.id), () => {
      const wasOn = settings.activeIntegrations.includes(def.id);
      const next = toggleDeclared(settings, def.id);
      if (!next) {
        setSwitch(sw, wasOn);
        return;
      }
      settings.activeIntegrations = next;
      onDeclaredChange();
    }) as HTMLButtonElement;

    const drawerId = `integration-drawer-${++itemIdCounter}`;
    const disclosureLabel = h("span", { text: t("Edit") });
    const disclosureChevron = h("span", { class: "integration-chevron", "aria-hidden": "true" }, svg(CHEVRON_DOWN_ICON, 12, { stroke: 2 }));
    const disclosureBtn = hasDrawer
      ? (h(
          "button",
          {
            type: "button",
            class: "integration-disclosure-btn",
            "aria-expanded": "false",
            "aria-controls": drawerId,
          },
          disclosureLabel,
          disclosureChevron,
        ) as HTMLButtonElement)
      : null;

    const controls = h("div", { class: "integration-row-controls" });
    if (disclosureBtn) controls.append(disclosureBtn);
    controls.append(sw);

    const row = h(
      "div",
      { class: hasDrawer ? "integration-row is-expandable" : "integration-row" },
      brandLogoBadge(def.id, def.color),
      h("div", { class: "integration-info" }, titleLine, statusLine),
      controls,
    );

    const drawer = hasDrawer ? h("div", { class: "integration-drawer", id: drawerId }) : null;
    const item = h("div", { class: "integration-item" }, row);
    if (drawer) {
      drawer.hidden = true;
      item.append(drawer);
    }

    const updateStatus = () => {
      if (def.id === "integration_spotify") {
        const installed = spotifyInstalled === true;
        statusLine.classList.toggle("is-ok", installed);
        statusLine.classList.toggle("is-warn", false);
        statusLine.classList.toggle("is-muted", !installed);
        statusTextEl.textContent = installed ? t("Installed") : t("Not installed");
        return;
      }
      if (def.id === "integration_yandex_music") {
        const installed = yandexMusicInstalled === true;
        statusLine.classList.toggle("is-ok", installed);
        statusLine.classList.toggle("is-warn", false);
        statusLine.classList.toggle("is-muted", !installed);
        statusTextEl.textContent = installed ? t("Installed") : t("Not installed");
        return;
      }
      if (def.id === "integration_coucoudoro") {
        statusLine.classList.remove("is-muted", "is-warn");
        statusLine.classList.add("is-ok");
        statusTextEl.textContent = coucoudoroSummary();
        return;
      }
      const total = def.fields.length;
      const setCount = def.fields.filter((f) => present[f.key]).length;
      const allSet = total > 0 && setCount === total;
      const partial = setCount > 0 && !allSet;
      statusLine.classList.toggle("is-ok", allSet);
      statusLine.classList.toggle("is-warn", partial);
      statusLine.classList.toggle("is-muted", setCount === 0);
      statusTextEl.textContent = allSet ? t("Key configured") : t("Key not configured");
    };

    const fieldSyncs: (() => void)[] = [];

    const updateRow = () => {
      const active = settings.activeIntegrations.includes(def.id);
      const full = !active && settings.activeIntegrations.length >= MAX_DECLARED;
      setSwitch(sw, active);
      sw.disabled = full;
      sw.title = full ? t("4 active — remove which?") : "";
      item.classList.toggle("is-active", active);
      updateStatus();
      for (const sync of fieldSyncs) sync();
    };

    if (def.id === "integration_spotify") spotifyRefreshers.push(updateStatus);
    if (def.id === "integration_yandex_music") yandexMusicRefreshers.push(updateStatus);

    if (drawer && disclosureBtn) {
      const setOpen = (next: boolean) => {
        if (next) openIds.add(def.id);
        else openIds.delete(def.id);
        item.classList.toggle("is-open", next);
        drawer.hidden = !next;
        disclosureBtn.setAttribute("aria-expanded", String(next));
        disclosureLabel.textContent = next ? t("Close") : t("Edit");
      };

      disclosureBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        setOpen(!openIds.has(def.id));
      });

      row.addEventListener("click", (e) => {
        const target = e.target as Node | null;
        if (!target) return;
        if (sw.contains(target) || disclosureBtn.contains(target)) return;
        setOpen(!openIds.has(def.id));
      });

      if (def.fields.length > 0) {
        const fieldsWrap = h("div", { class: "integration-fields" });
        const feedback = h("div", { class: "integration-drawer-feedback" });
        feedback.hidden = true;
        let feedbackTimer: number | null = null;

        const showFeedback = (kind: "ok" | "err", message: string) => {
          if (feedbackTimer !== null) window.clearTimeout(feedbackTimer);
          feedback.className = `integration-drawer-feedback ${kind}`;
          feedback.textContent = message;
          feedback.hidden = false;
          if (kind === "ok") {
            feedbackTimer = window.setTimeout(() => {
              feedback.hidden = true;
              feedback.textContent = "";
              feedbackTimer = null;
            }, 2600);
          }
        };

        for (const field of def.fields) {
          const inputId = `int-field-${field.key}`;
          const statePill = h("span", { class: "integration-field-badge" });
          const input = h("input", {
            id: inputId,
            class: "integration-input",
            type: field.secret ? "password" : "url",
            autocomplete: "off",
            spellcheck: "false",
          }) as HTMLInputElement;
          const saveBtn = h("button", { type: "button", class: "integration-save-btn", text: t("Save") }) as HTMLButtonElement;
          const clearBtn = h("button", { type: "button", class: "integration-clear-btn", text: t("Clear") }) as HTMLButtonElement;

          const syncField = () => {
            const hasValue = !!present[field.key];
            const storedHint = `••••••  ${t("(stored)")}`;
            input.placeholder = hasValue ? storedHint : field.placeholder;
            statePill.classList.toggle("is-stored", hasValue);
            statePill.textContent = hasValue ? t("Key configured") : t("Key not configured");
            clearBtn.hidden = !hasValue;
            clearBtn.disabled = !hasValue;
            saveBtn.classList.toggle("primary", (input.value ?? "").trim().length > 0);
          };

          const commitValue = async (rawValue: string) => {
            const value = (rawValue ?? "").trim();
            saveBtn.disabled = true;
            clearBtn.disabled = true;
            try {
              await Bridge.secretSet(field.key, value);
              const nowPresent = value.length > 0;
              present[field.key] = nowPresent;
              input.value = "";
              syncField();
              updateStatus();
              onKeyChanged(field.key, nowPresent);
              showFeedback("ok", nowPresent ? t("✓ Key saved.") : t("Key not configured"));
            } catch (err) {
              showFeedback("err", t("Could not save: {error}", { error: String(err) }));
            } finally {
              saveBtn.disabled = false;
              syncField();
            }
          };

          input.addEventListener("input", () => {
            saveBtn.classList.toggle("primary", (input.value ?? "").trim().length > 0);
          });
          input.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void commitValue(input.value);
            }
          });
          saveBtn.addEventListener("click", () => void commitValue(input.value));
          clearBtn.addEventListener("click", () => void commitValue(""));

          syncField();
          fieldSyncs.push(syncField);

          fieldsWrap.append(
            h(
              "div",
              { class: "integration-field" },
              h(
                "div",
                { class: "integration-field-head" },
                h("label", { for: inputId, class: "integration-field-label", text: t(field.label) }),
                statePill,
              ),
              h(
                "div",
                { class: "integration-field-control" },
                input,
                h("div", { class: "integration-field-actions" }, saveBtn, clearBtn),
              ),
            ),
          );
        }

        drawer.append(fieldsWrap, feedback);
      }

      if (def.id === "integration_coucoudoro") {
        const ctrl = CoucoudoroController.shared;
        ctrl.loadConfig();
        let workMin = Math.round(ctrl.config.work / 60);
        let restMin = Math.round(ctrl.config.rest / 60);

        const makeDurationField = (key: string, labelText: string, initial: number, onCommit: (val: number) => void) => {
          const id = `coucoudoro-${key}`;
          const input = h("input", {
            id,
            class: "integration-duration-input",
            type: "number",
            min: "1",
            max: "60",
            value: String(initial),
          }) as HTMLInputElement;

          const apply = () => {
            const clamped = clampMinutes(Number(input.value), initial);
            input.value = String(clamped);
            onCommit(clamped);
          };
          input.addEventListener("change", apply);
          input.addEventListener("blur", apply);
          input.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              apply();
              input.blur();
            }
          });

          return h(
            "div",
            { class: "coucoudoro-field" },
            h("label", { for: id, class: "coucoudoro-field-label", text: labelText }),
            h(
              "div",
              { class: "coucoudoro-input-wrap" },
              input,
              h("span", { class: "coucoudoro-unit", text: t("min") }),
            ),
          );
        };

        const persistDurations = () => {
          ctrl.config.work = workMin * 60;
          ctrl.config.rest = restMin * 60;
          ctrl.saveConfig();
          updateStatus();
        };

        drawer.append(
          h(
            "div",
            { class: "coucoudoro-grid" },
            makeDurationField("work", t("Work"), workMin, (v) => {
              workMin = v;
              persistDurations();
            }),
            makeDurationField("rest", t("Rest"), restMin, (v) => {
              restMin = v;
              persistDurations();
            }),
          ),
        );
      }

      if (def.hint) {
        drawer.append(h("div", { class: "integration-drawer-hint", text: t(def.hint) }));
      }
    }

    updateRow();
    rowUpdaters.push(updateRow);
    list.append(item);
  }

  refreshHeader();
  declaredViews.push(() => {
    refreshHeader();
    for (const update of rowUpdaters) update();
  });

  const surface = h("div", { class: "integrations-surface" }, securityBar, list);

  return h(
    "div",
    { class: "integrations-group", "data-anchor": "integrations.all" },
    h(
      "div",
      { class: "integrations-group-header" },
      h("h2", { class: "integrations-group-title", text: t("Integrations") }),
      slotMeter,
    ),
    surface,
  );
}
