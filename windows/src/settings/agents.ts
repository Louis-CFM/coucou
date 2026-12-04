// Settings → Agents: Claude Code hooks, coding agent hook/plugin installers
// (with exact diff preview & backup before any write), Antigravity command
// approvals, and Claude/Codex plan usage telemetry.

import { Bridge, onEvent, type AgentHookStatus, type AgyApprovalsStatus, type HookStatus } from "../core/bridge";
import type { Settings } from "../core/state";
import { t } from "../i18n/i18n";
import { KNOWN_AGENTS } from "../island/agents";
import { clear, h } from "../views/dom";
import { renderDiff, reviewChange, statusDot, type Change } from "./parts";
import { planSection } from "./pills";

export interface AgentsPageContext {
  settings: Settings;
  status: HookStatus;
  agents: AgentHookStatus[] | null;
  save: () => Promise<void>;
  toggle: (on: boolean, onChange: (v: boolean) => void) => HTMLElement;
}

/** In the current language (src/i18n); the settings window redraws on a change. */
const TEXT = {
  get title() { return t("Agents"); },
  get intro() {
    return t("Show other coding agents in the island. Coucou adds its entries to each agent's own config: you see the exact change and where the backup goes before anything is written, and uninstalling removes only what Coucou added.");
  },
  get none() { return t("Coucou could not list the agents."); },
  get approvals() { return t("Sessions, and Allow / Deny from the island"); },
  get displayOnly() { return t("Sessions — approvals stay in the agent"); },
  get install() { return t("Install…"); },
  get reinstall() { return t("Reinstall…"); },
  get uninstall() { return t("Uninstall…"); },
  get relayMissing() { return t("The relay isn't installed yet. Restart Coucou."); },
  // Antigravity: the Mac's own strings (hooks.antigravity.approvals*, Settings → Antigravity).
  get agyApprovals() { return t("Approve commands from the notch"); },
  get agyApprovalsOn() { return t("Before Antigravity runs a shell command that none of its rules covers, the notch asks you first: Allow, Deny or Reply in terminal. Antigravity waits up to 2 min, then asks in its terminal. Coucou can't see Antigravity's mode, so in Auto mode the notch also asks about commands Antigravity would have run on its own."); },
  get agyApprovalsOff() { return t("Antigravity asks for permission in its terminal, as usual."); },
  get agyApprovalsUpdate() { return t("Click Install hooks once more, then restart Antigravity: hooks from an older Coucou don't let it wait for your answer."); },
  previewInstall: (name: string) => t("This is exactly what changes for {name}. Nothing else is touched.", { name }),
  get previewRemove() { return t("This removes Coucou's entries only. Everything else stays."); },
  backup: (to: string) => (to ? t("Backup → {path}", { path: to }) : t("No existing file — nothing to back up.")),
  get confirmInstall() { return t("Back up and write"); },
  get confirmRemove() { return t("Back up and remove"); },
  get cancel() { return t("Cancel"); },
  get back() { return t("Back"); },
  done: (backups: string, note: string) => {
    const saved = backups
      ? t("Done. Previous version saved as {paths}.", { paths: backups.split("\n").join(", ") })
      : t("Done.");
    return `${saved} ${note}`;
  },
  failed: (err: unknown) => t("Could not write: {error}", { error: errorText(err) }),
};

const HOOKS_CHANGE: Change = {
  preview: (install) => Bridge.hooksPreview(install),
  apply: (install, fingerprint) => Bridge.hooksApply(install, fingerprint),
  get installText() { return t("This is exactly what will change in your settings.json. Your own hooks are left untouched."); },
  get removeText() { return t("This removes Coucou's entries only. Your own hooks are left untouched."); },
  get installButton() { return t("Back up and write"); },
  get removeButton() { return t("Back up and remove"); },
  done: (backup) => backup
    ? t("Done. Previous settings saved as {backup}. Open a new Claude Code session to pick the hooks up.", { backup })
    : t("Done. Open a new Claude Code session to pick the hooks up."),
};

function errorText(err: unknown): string {
  return String(err).replace(/^Error:\s*/, "");
}

function defaultSwitch(on: boolean, onChange: (v: boolean) => void): HTMLElement {
  let state = on;
  const btn = h("button", {
    type: "button",
    class: on ? "switch on" : "switch",
    role: "switch",
    "aria-checked": String(on),
  });
  btn.addEventListener("click", () => {
    state = !state;
    btn.classList.toggle("on", state);
    btn.setAttribute("aria-checked", String(state));
    onChange(state);
  });
  return btn;
}

/** Primary Claude Code hooks & relay panel (`~/.claude/settings.json`). */
export function claudeSection(status: HookStatus): HTMLElement {
  const pill = h("span", { class: "agents-status-pill" });
  const body = h("div", { class: "agents-claude-body" });

  const section = h(
    "section",
    { class: "agents-group agents-claude-group", "data-anchor": "agents.claude" },
    h(
      "div",
      { class: "agents-group-header" },
      h(
        "h2",
        { class: "agents-group-title" },
        h("i", { class: "agents-brand-dot", style: "background:#D97757" }),
        h("span", { text: "Claude Code" }),
      ),
      pill,
    ),
    h("div", { class: "agents-surface agents-claude-surface" }, body),
  );

  const syncHeaderPill = () => {
    clear(pill);
    pill.classList.toggle("is-ok", status.installed);
    pill.classList.toggle("is-muted", !status.installed);
    pill.append(
      statusDot(status.installed),
      h("span", { text: status.installed ? t("Hooks installed") : t("Hooks not installed") }),
    );
  };

  const redraw = () => {
    syncHeaderPill();
    clear(body);
    draw();
  };

  const rebuild = async () => {
    const fresh = await Bridge.hooksStatus();
    if (fresh) Object.assign(status, fresh);
    redraw();
  };

  function draw() {
    syncHeaderPill();
    body.append(
      h("div", {
        class: "agents-surface-intro",
        text: status.installed
          ? t("Coucou is hooked into your Claude Code sessions. Tool calls, questions and permission requests show up in the island, and you can answer them there.")
          : t("Install the hooks to see your Claude Code sessions in the island and approve permissions without leaving what you are doing."),
      }),
      h(
        "div",
        { class: "agents-kv-list" },
        h(
          "div",
          { class: "agents-kv-row" },
          h("span", { class: "agents-kv-label", text: "settings.json" }),
          h("code", { class: "agents-kv-path", text: status.settingsPath || "—" }),
        ),
        h(
          "div",
          { class: "agents-kv-row" },
          h("span", { class: "agents-kv-label", text: t("Relay") }),
          h(
            "div",
            { class: "agents-kv-value" },
            h("code", { class: "agents-kv-path", text: status.hookPath || "—" }),
            h(
              "span",
              { class: `agents-status-pill compact ${status.hookReady ? "is-ok" : "is-muted"}` },
              statusDot(status.hookReady),
              h("span", { text: status.hookReady ? t("installed") : t("not installed") }),
            ),
          ),
        ),
      ),
    );

    const notices: HTMLElement[] = [];
    if (!status.hookReady) {
      notices.push(h("div", {
        class: "agents-notice warn",
        text: t("coucou-hook.exe is not in place yet. Restart Coucou; if it still fails, build it with `cargo build -p coucou-hook`."),
      }));
    }
    if (status.relayError) {
      notices.push(h("div", {
        class: "agents-notice warn",
        text: t("The hook relay could not start ({error}). Hooks will not reach Coucou.", { error: status.relayError }),
      }));
    }
    if (notices.length) {
      body.append(h("div", { class: "agents-notices" }, ...notices));
    }

    const actions = h("div", { class: "agents-card-actions agents-claude-actions" });
    const install = h("button", {
      type: "button",
      class: status.installed ? "agents-btn" : "agents-btn primary",
      text: status.installed ? t("Reinstall hooks…") : t("Install hooks…"),
      onclick: () => void reviewChange(body, HOOKS_CHANGE, true, redraw, () => void rebuild()),
    }) as HTMLButtonElement;
    // Writing hook commands that point at a relay which isn't there would give
    // every Claude Code session a broken hook and nothing to show for it.
    if (!status.hookReady) {
      install.disabled = true;
      install.title = t("The relay isn't installed yet.");
    }
    actions.append(install);
    if (status.installed) {
      actions.append(h("button", {
        type: "button",
        class: "agents-btn danger",
        text: t("Uninstall hooks…"),
        onclick: () => void reviewChange(body, HOOKS_CHANGE, false, redraw, () => void rebuild()),
      }));
    }
    body.append(actions);
  }

  draw();
  void onEvent<string | null>("pipe-error", (err) => {
    if (!section.isConnected) return;
    status.relayError = err ?? null;
    redraw();
  });
  return section;
}

/** Coding agents other than Claude Code: 3-column bento grid with inline diff confirmation. */
export function agentsSection(
  list: AgentHookStatus[] | null,
  toggle: (on: boolean, onChange: (v: boolean) => void) => HTMLElement = defaultSwitch,
): HTMLElement {
  const countBadge = h("span", { class: "agents-header-meta" });
  const grid = h("div", { class: "agents-grid" });
  const installedIds = new Map<string, boolean>();

  const syncCount = () => {
    const total = installedIds.size;
    if (total === 0) {
      countBadge.hidden = true;
      countBadge.textContent = "";
      return;
    }
    const active = [...installedIds.values()].filter(Boolean).length;
    countBadge.hidden = false;
    countBadge.textContent = `${active}/${total}`;
  };

  if (!list || list.length === 0) {
    grid.append(
      h(
        "div",
        { class: "agents-empty-surface" },
        h("div", { class: "agents-empty-text", text: TEXT.none }),
      ),
    );
  } else {
    for (const status of list) {
      installedIds.set(status.id, status.installed);
      grid.append(
        agentBlock(status, toggle, (nextInstalled) => {
          installedIds.set(status.id, nextInstalled);
          syncCount();
        }),
      );
    }
  }
  syncCount();

  return h(
    "section",
    { class: "agents-group agents-list-group" },
    h(
      "div",
      { class: "agents-group-header" },
      h("h2", { class: "agents-group-title" }, h("span", { text: TEXT.title })),
      countBadge,
    ),
    h("div", { class: "agents-section-desc", text: TEXT.intro }),
    grid,
  );
}

function agentBlock(
  initial: AgentHookStatus,
  toggle: (on: boolean, onChange: (v: boolean) => void) => HTMLElement,
  onInstalledChange: (installed: boolean) => void,
): HTMLElement {
  let status = initial;
  /** Antigravity only: Approve commands from the notch. */
  let agy: AgyApprovalsStatus | null = null;
  const brandColor = KNOWN_AGENTS[status.id]?.color;

  const head = h("div", { class: "agent-card-head" });
  const body = h("div", { class: "agent-card-body" });
  const card = h(
    "article",
    { class: "agent-card", "data-anchor": `agents.${status.id}` },
    head,
    body,
  );

  async function refresh() {
    const fresh = (await Bridge.agentHooksList())?.find((a) => a.id === status.id);
    if (fresh) status = fresh;
    if (status.id === "antigravity") agy = await Bridge.agyApprovalsStatus();
    onInstalledChange(status.installed);
    draw();
  }

  function draw() {
    card.classList.remove("is-reviewing");
    card.classList.toggle("is-installed", status.installed);
    clear(head);
    clear(body);

    const hasApprovals = Boolean(status.approvals || agy?.enabled);
    const install = h("button", {
      type: "button",
      class: status.installed ? "agents-btn" : "agents-btn primary",
      text: status.installed ? TEXT.reinstall : TEXT.install,
      onclick: () => void showPreview(true),
    }) as HTMLButtonElement;
    // A hook pointing at a relay that isn't there would break the agent's hooks.
    if (!status.hookReady) {
      install.disabled = true;
      install.title = TEXT.relayMissing;
    }

    head.append(
      h(
        "div",
        { class: "agent-card-identity" },
        h("i", {
          class: "agents-brand-dot",
          style: `background:${brandColor ?? (status.installed ? "#34d399" : "#71717a")}`,
        }),
        h("span", { class: "agent-card-name", text: status.name }),
      ),
      h(
        "span",
        { class: `agents-status-pill compact ${status.installed ? "is-ok" : "is-muted"}` },
        statusDot(status.installed),
        h("span", { text: status.installed ? t("Installed") : t("Not installed") }),
      ),
    );

    body.append(
      h("div", {
        class: `agent-card-cap ${hasApprovals ? "is-approvals" : ""}`,
        text: hasApprovals ? TEXT.approvals : TEXT.displayOnly,
      }),
      h("code", { class: "agent-card-path", text: status.path }),
    );

    if (status.id === "antigravity" && status.installed && agy) {
      body.append(agyApprovalsRow(agy));
    }

    const actions = h("div", { class: "agents-card-actions" }, install);
    if (status.installed) {
      actions.append(h("button", {
        type: "button",
        class: "agents-btn danger",
        text: TEXT.uninstall,
        onclick: () => void showPreview(false),
      }));
    }
    body.append(actions);
  }

  /**
   * Antigravity's commands waiting for Allow / Deny on the island, as on the Mac: off by
   * default, shown once the hooks are installed. Hooks written by an older Coucou give
   * Antigravity 10 s, too short to wait for a click: they must be installed again.
   */
  function agyApprovalsRow(current: AgyApprovalsStatus): HTMLElement {
    const hint = h("div", { class: "agent-agy-hint" });
    const update = h("div", { class: "agents-notice warn", text: TEXT.agyApprovalsUpdate });
    const note = h("div", { class: "agents-notice err" });
    note.hidden = true;

    const show = (s: AgyApprovalsStatus) => {
      hint.textContent = s.enabled ? TEXT.agyApprovalsOn : TEXT.agyApprovalsOff;
      update.hidden = !(s.enabled && !s.hooksReady);
    };

    const sw = toggle(current.enabled, (next) => {
      void (async () => {
        note.textContent = "";
        note.hidden = true;
        try {
          agy = await Bridge.agyApprovalsSetEnabled(next);
          show(agy);
        } catch (err) {
          sw.classList.toggle("on", !next);
          sw.setAttribute("aria-checked", String(!next));
          note.textContent = errorText(err);
          note.hidden = false;
        }
      })();
    });
    sw.setAttribute("aria-label", TEXT.agyApprovals);
    show(current);

    return h(
      "div",
      { class: "agent-agy-box" },
      h(
        "div",
        { class: "agent-agy-row" },
        h("span", { class: "agent-agy-label", text: TEXT.agyApprovals }),
        sw,
      ),
      hint,
      update,
      note,
    );
  }

  async function showPreview(install: boolean) {
    let plan;
    try {
      plan = await Bridge.agentHooksPreview(status.id, install);
    } catch (err) {
      // An unreadable or unexpected config stops here rather than being
      // treated as empty and written over.
      card.classList.add("is-reviewing");
      clear(body);
      body.append(
        h("div", { class: "agents-notice err", text: errorText(err) }),
        h(
          "div",
          { class: "agents-card-actions" },
          h("button", { type: "button", class: "agents-btn", text: TEXT.back, onclick: draw }),
        ),
      );
      return;
    }

    card.classList.add("is-reviewing");
    clear(body);
    body.append(
      h("div", { class: "agents-review-note", text: install ? TEXT.previewInstall(status.name) : TEXT.previewRemove }),
      renderDiff(plan.diff),
      h("div", { class: "agents-review-backup" }, h("code", { class: "path", text: TEXT.backup(plan.backup) })),
    );

    const confirm = h("button", {
      type: "button",
      class: install ? "agents-btn primary" : "agents-btn danger",
      text: install ? TEXT.confirmInstall : TEXT.confirmRemove,
    }) as HTMLButtonElement;
    confirm.addEventListener("click", async () => {
      confirm.disabled = true;
      try {
        const backups = await Bridge.agentHooksApply(status.id, install, plan.fingerprint);
        clear(body);
        body.append(h("div", { class: "agents-notice ok", text: TEXT.done(backups, install ? status.note : "") }));
        window.setTimeout(() => void refresh(), 2600);
      } catch (err) {
        confirm.disabled = false;
        body.append(h("div", { class: "agents-notice err", text: TEXT.failed(err) }));
      }
    });

    body.append(
      h(
        "div",
        { class: "agents-card-actions" },
        confirm,
        h("button", { type: "button", class: "agents-btn", text: TEXT.cancel, onclick: draw }),
      ),
    );
  }

  draw();
  if (status.id === "antigravity") void refresh();
  return card;
}

/** Builds the complete macOS-styled Agents settings workspace. */
export function agentsPageSections(ctx: AgentsPageContext): HTMLElement[] {
  const claude = claudeSection(ctx.status);
  const plan = planSection({
    settings: ctx.settings,
    status: ctx.status,
    save: ctx.save,
    toggle: ctx.toggle,
  });
  plan.setAttribute("data-anchor", "agents.plan");

  const topGrid = h("div", { class: "agents-top-grid" }, claude, plan);
  const list = agentsSection(ctx.agents, ctx.toggle);
  return [h("div", { class: "agents-root" }, topGrid, list)];
}
