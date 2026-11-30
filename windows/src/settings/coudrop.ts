// Settings → Coudrop (windows/src/settings/coudrop.ts)
// Premium macOS-inspired full-width redesign with connection status, preferences,
// download folder, and recent transfers — all existing functionality preserved.

import { Bridge, type CoudropReceivedFile } from "../core/bridge";
import type { Settings } from "../core/state";
import { State } from "../core/state";
import { h, svg } from "../views/dom";
import { ICONS } from "../views/icons";
import { tl, type Msg } from "../i18n/i18n";

type Toggle = (on: boolean, onChange: (v: boolean) => void) => HTMLElement;
type Save = (patch: Partial<Settings>) => Promise<void>;

/** Format byte size to human readable */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ── Section label ─────────────────────────────────────────────────────────────

function sectionLabel(text: string | Msg, pill?: HTMLElement): HTMLElement {
  const label = h("h2", { class: "cd-section-label", text });
  return pill
    ? h("div", { class: "cd-section-header" }, label, pill)
    : h("div", { class: "cd-section-header" }, label);
}

// ── Status pill ───────────────────────────────────────────────────────────────

function statusPill(connected: boolean): HTMLElement {
  const dot = h("span", { class: "cd-pill-dot" });
  const text = h("span", {
    class: "cd-pill-text",
    text: connected ? tl("Connected") : "Offline",
  });
  return h(
    "span",
    { class: `cd-status-pill ${connected ? "is-ok" : "is-muted"}` },
    dot,
    text,
  );
}

// ── Settings row ──────────────────────────────────────────────────────────────

function settingsRow(
  title: string,
  desc: string,
  control: HTMLElement,
  noDivider = false,
): HTMLElement {
  const copy = h(
    "div",
    { class: "cd-row-copy" },
    h("span", { class: "cd-row-title", text: title }),
    h("span", { class: "cd-row-desc", text: desc }),
  );
  return h(
    "div",
    { class: `cd-row${noDivider ? " no-divider" : ""}` },
    copy,
    control,
  );
}

// ── Main export ───────────────────────────────────────────────────────────────

export function coudropSettingsSection(
  makeToggle: Toggle,
  settings: Settings,
  save: Save,
): HTMLElement {
  const page = h("section", { class: "coudrop-page" });
  const note = h("div", { class: "hint" });
  let sendInFlight = false;

  // Hidden file picker for sending files from settings
  const fileInput = h("input", {
    type: "file",
    multiple: "true",
    style: "display:none",
  }) as HTMLInputElement;

  fileInput.addEventListener("change", () => {
    if (sendInFlight) {
      fileInput.value = "";
      return;
    }
    if (fileInput.files && fileInput.files.length > 0) {
      const files = Array.from(fileInput.files);
      const paths = files
        .map((f) => (f as unknown as { path?: string }).path || f.name)
        .filter(Boolean);
      fileInput.value = "";
      if (paths.length > 0) {
        sendInFlight = true;
        note.textContent = `Sending ${paths.length} file(s) to phone...`;
        void Bridge.coudropSendFiles(paths)
          .catch((err) => {
            note.textContent = String(err);
          })
          .finally(() => {
            sendInFlight = false;
          });
      }
    }
  });

  // ── Hero ──────────────────────────────────────────────────────────────────

  const heroCanvas = h("canvas", { class: "cd-hero-backdrop", "aria-hidden": "true" });
  const heroTitle = h("h1", { class: "cd-hero-title", text: "Coudrop" });
  const heroSub = h("p", {
    class: "cd-hero-sub",
    text: "Zero-cloud peer-to-peer file transfer between PC and phone.",
  });
  const heroCopy = h("div", { class: "cd-hero-copy" }, heroTitle, heroSub);
  const hero = h("div", { class: "cd-hero" }, heroCanvas, heroCopy);

  // ── Top two-column grid ───────────────────────────────────────────────────

  // LEFT: Connection surface
  const isOnline = State.coudropConnected;
  const devName = State.coudropConnectedDevice || tl("Paired Phone");

  const connPill = statusPill(isOnline);

  const connTitle = h("span", {
    class: "cd-conn-name",
    text: isOnline ? devName : tl("Phone offline"),
  });
  const connSub = h("span", {
    class: "cd-conn-sub",
    text: isOnline
      ? "Ready to receive files"
      : "Open Coucou on your phone to connect",
  });
  const connMeta = h("div", { class: "cd-conn-meta" }, connTitle, connSub);

  const sendBtn = h("button", {
    class: `cd-btn primary${isOnline ? "" : " disabled"}`,
    text: "Send files to phone…",
    disabled: !isOnline,
    onclick: () => fileInput.click(),
  });

  const connBody = h("div", { class: "cd-surface cd-conn-surface" },
    h("div", { class: "cd-conn-top" }, connMeta, connPill),
    h("div", { class: "cd-conn-actions" }, sendBtn),
  );

  // RIGHT: Security surface — inline text bullet rows (no missing icon deps)
  const secRow = (label: string) =>
    h(
      "div",
      { class: "cd-sec-row" },
      h("span", { class: "cd-sec-dot" }),
      h("span", { class: "cd-sec-label", text: label }),
    );

  const secBody = h("div", { class: "cd-surface cd-sec-surface" },
    h("div", { class: "cd-sec-badge" },
      h("span", { class: "cd-sec-badge-dot" }),
      h("span", { class: "cd-sec-badge-text", text: "TLS Encrypted" }),
    ),
    h("div", { class: "cd-sec-rows" },
      secRow("Peer-to-peer, no relay"),
      secRow("No file size limit"),
      secRow("No internet required"),
      secRow("No compression"),
    ),
  );

  const topGrid = h("div", { class: "cd-top-grid" }, connBody, secBody);

  // ── Preferences surface ───────────────────────────────────────────────────

  const notchSwitch = makeToggle(settings.showTabCoudrop !== false, (next) => {
    void save({ showTabCoudrop: next });
  });
  const autoOpenSwitch = makeToggle(settings.coudropAutoOpen ?? false, (next) => {
    void save({ coudropAutoOpen: next });
  });
  const soundSwitch = makeToggle(settings.coudropSound !== false, (next) => {
    void save({ coudropSound: next });
  });

  const prefsSurface = h(
    "div",
    { class: "cd-surface cd-prefs-surface" },
    settingsRow(
      "Show Coudrop in Notch header",
      "Displays the Coudrop drop target tab in your top notch navigation bar for instant access.",
      notchSwitch,
    ),
    settingsRow(
      "Auto-open received files",
      "Automatically opens received photos, documents, and files in your default Windows apps.",
      autoOpenSwitch,
    ),
    settingsRow(
      "Transfer sound effects",
      "Plays audio chimes when file transfers start and complete.",
      soundSwitch,
      true,
    ),
  );

  const prefsGroup = h("section", { class: "cd-group", "data-anchor": "coudrop.prefs" },
    sectionLabel(tl("Preferences")),
    prefsSurface,
  );

  // ── Download folder surface ───────────────────────────────────────────────

  const pathDisplay = h("span", {
    class: "cd-path-text",
    text: tl("Loading…"),
  }) as HTMLSpanElement;

  const folderIcon = svg(ICONS.folder, 14);
  const pathCapsule = h(
    "div",
    { class: "cd-path-capsule", title: "Destination folder" },
    h("span", { class: "cd-path-icon" }, folderIcon),
    pathDisplay,
  );

  const browseBtn = h("button", { class: "cd-btn", text: "Browse…" });
  const resetBtn = h("button", {
    class: "cd-btn subtle",
    text: "Reset",
    style: "display: none;",
  });
  const openFolderBtn = h("button", {
    class: "cd-btn",
    text: tl("Open folder"),
    onclick: () => void Bridge.coudropOpenFolder(),
  });

  const updatePathDisplay = (dir: string) => {
    if (dir) {
      pathDisplay.textContent = dir;
      pathCapsule.title = dir;
      resetBtn.style.display = "";
    } else {
      pathDisplay.textContent = "Default (Downloads\\Coudrop)";
      pathCapsule.title = "Default: Downloads\\Coudrop";
      resetBtn.style.display = "none";
    }
  };

  void Bridge.coudropGetDownloadDir().then((dir) => {
    updatePathDisplay(dir || "");
  });

  browseBtn.addEventListener("click", async () => {
    browseBtn.disabled = true;
    try {
      const chosen = await Bridge.coudropPickDownloadDir();
      if (chosen) {
        await Bridge.coudropSetDownloadDir(chosen);
        await save({ coudropDownloadDir: chosen });
        updatePathDisplay(chosen);
      }
    } catch {
      // ignore cancellation
    } finally {
      browseBtn.disabled = false;
    }
  });

  resetBtn.addEventListener("click", async () => {
    await Bridge.coudropSetDownloadDir("");
    await save({ coudropDownloadDir: "" });
    updatePathDisplay("");
  });

  const folderControl = h("div", { class: "cd-folder-control" },
    pathCapsule,
    h("div", { class: "cd-folder-btns" }, browseBtn, resetBtn, openFolderBtn),
  );

  const folderSurface = h(
    "div",
    { class: "cd-surface cd-folder-surface" },
    settingsRow(
      "Download folder",
      "Files received from your phone are saved here. Choose any folder or reset to default.",
      folderControl,
      true,
    ),
  );

  const folderGroup = h("section", { class: "cd-group", "data-anchor": "coudrop.folder" },
    sectionLabel("Storage"),
    folderSurface,
  );

  // ── Recent transfers surface ──────────────────────────────────────────────

  const historyCard = h("div", { class: "cd-surface cd-history-surface" });

  const renderHistory = (files: CoudropReceivedFile[]) => {
    historyCard.replaceChildren();
    if (!files || files.length === 0) {
      historyCard.append(
        h("div", { class: "cd-empty-state" },
          h("span", { class: "cd-empty-icon" }, svg(ICONS.phoneArrowUp, 20)),
          h("span", {
            class: "cd-empty-text",
            text: "No files transferred yet. Drop files onto the Notch or share from your phone!",
          }),
        ),
      );
      return;
    }
    for (const file of files.slice(0, 10)) {
      const checkIcon = svg(ICONS.check, 12);
      const fileItem = h(
        "div",
        { class: "cd-history-item" },
        h(
          "div",
          { class: "cd-history-item-left" },
          h("span", { class: "cd-history-check" }, checkIcon),
          h("span", { class: "cd-history-name", text: file.name }),
        ),
        h(
          "div",
          { class: "cd-history-right" },
          h("span", { class: "cd-history-size", text: formatBytes(file.size) }),
          h("button", {
            class: "cd-btn",
            style: "padding: 2px 8px; font-size: 11px;",
            text: tl("Open"),
            onclick: () => {
              if (file.path) void Bridge.coudropOpenFile(file.path);
            },
          }),
        ),
      );
      historyCard.append(fileItem);
    }
  };

  void Bridge.coudropGetHistory().then((history) => {
    renderHistory(history || State.coudropReceivedFiles);
  });

  const historyGroup = h("section", { class: "cd-group", "data-anchor": "coudrop.transfers" },
    sectionLabel("Recent Transfers"),
    historyCard,
  );

  // ── Assemble ──────────────────────────────────────────────────────────────

  page.append(
    fileInput,
    hero,
    topGrid,
    prefsGroup,
    folderGroup,
    historyGroup,
    note,
  );

  return page;
}
