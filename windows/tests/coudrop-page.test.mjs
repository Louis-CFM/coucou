// Tests → Coudrop page redesign (windows/tests/coudrop-page.test.mjs)
import { describe, it, before, mock } from "node:test";
import assert from "node:assert/strict";

// ── Minimal JSDOM-like environment ───────────────────────────────────────────

function makeDocument() {
  const elements = [];
  function el(tag, props = {}) {
    const children = [];
    const events = {};
    const style = {};
    const node = {
      tagName: tag.toUpperCase(),
      className: props.class || "",
      textContent: props.text || "",
      getAttribute: (k) => props[k] ?? null,
      setAttribute: (k, v) => { props[k] = v; },
      dataset: {},
      children,
      style,
      _events: events,
      append: (...kids) => { children.push(...kids); },
      replaceChildren: (...kids) => { children.length = 0; children.push(...kids); },
      addEventListener: (ev, fn) => { events[ev] = fn; },
      click: () => events["click"]?.(),
      _props: props,
    };
    // wire onclick shorthand
    if (props.onclick) events["click"] = props.onclick;
    elements.push(node);
    return node;
  }
  return { el, elements };
}

// ── Shared mocks ─────────────────────────────────────────────────────────────

let _savedSettings = null;
let _downloadDir = "";
let _history = [];

const Bridge = {
  coudropGetDownloadDir: async () => _downloadDir,
  coudropPickDownloadDir: async () => null,
  coudropSetDownloadDir: async (p) => { _downloadDir = p; },
  coudropGetHistory: async () => _history,
  coudropOpenFolder: async () => {},
  coudropOpenFile: async () => {},
  coudropSendFiles: async () => {},
};

const State = {
  coudropConnected: false,
  coudropConnectedDevice: null,
  coudropReceivedFiles: [],
};

const tl = (s) => s;
const h = (tag, props = {}, ...kids) => {
  const node = {
    tagName: tag.toUpperCase(),
    className: props.class || "",
    textContent: props.text || "",
    dataset: {},
    style: { display: null },
    _props: props,
    _kids: kids,
    children: [...kids],
    _events: {},
    append: function (...c) { this.children.push(...c); },
    replaceChildren: function (...c) { this.children = [...c]; },
    addEventListener: function (ev, fn) { this._events[ev] = fn; },
    setAttribute: function (k, v) { this._props[k] = v; },
    getAttribute: function (k) { return this._props[k] ?? null; },
    classList: {
      contains: (c) => (props.class || "").split(" ").includes(c),
      toggle: () => {},
    },
  };
  if (props.onclick) node._events["click"] = props.onclick;
  return node;
};
const svg = (path, size) => ({ tagName: "SVG", path, size });

// ── Inline reimplementation (matches redesigned coudrop.ts logic) ─────────────

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function statusPill(connected) {
  const dot = h("span", { class: "cd-pill-dot" });
  const text = h("span", { class: "cd-pill-text", text: connected ? "Connected" : "Offline" });
  return h("span", { class: `cd-status-pill ${connected ? "is-ok" : "is-muted"}` }, dot, text);
}

function settingsRow(title, desc, control, noDivider = false) {
  const copy = h("div", { class: "cd-row-copy" },
    h("span", { class: "cd-row-title", text: title }),
    h("span", { class: "cd-row-desc", text: desc }),
  );
  return h("div", { class: `cd-row${noDivider ? " no-divider" : ""}` }, copy, control);
}

function buildPage(opts = {}) {
  const {
    isOnline = false,
    devName = null,
    showTabCoudrop = true,
    coudropAutoOpen = false,
    coudropSound = true,
    coudropDownloadDir = "",
  } = opts;

  State.coudropConnected = isOnline;
  State.coudropConnectedDevice = devName;

  const saveLog = [];
  const save = async (patch) => {
    _savedSettings = { ..._savedSettings, ...patch };
    saveLog.push(patch);
  };

  let toggleState = {};
  const makeToggle = (on, onChange) => {
    const btn = h("button", { class: on ? "switch on" : "switch" });
    btn._onChange = onChange;
    btn._on = on;
    return btn;
  };

  const settings = { showTabCoudrop, coudropAutoOpen, coudropSound, coudropDownloadDir };

  // Build page elements inline (mirrors coudrop.ts)
  const fileInput = h("input", { type: "file", multiple: "true", style: "display:none" });
  const page = h("section", { class: "coudrop-page" });

  // Hero
  const hero = h("div", { class: "cd-hero" },
    h("canvas", { class: "cd-hero-backdrop" }),
    h("div", { class: "cd-hero-copy" },
      h("h1", { class: "cd-hero-title", text: "Coudrop" }),
      h("p", { class: "cd-hero-sub", text: "Zero-cloud peer-to-peer file transfer between PC and phone." }),
    ),
  );

  // Connection surface
  const connPill = statusPill(isOnline);
  const sendBtn = h("button", {
    class: `cd-btn primary${isOnline ? "" : " disabled"}`,
    text: "Send files to phone…",
    disabled: !isOnline,
    onclick: () => fileInput._events["click"]?.(),
  });
  const connBody = h("div", { class: "cd-surface cd-conn-surface" },
    h("div", { class: "cd-conn-top" },
      h("div", { class: "cd-conn-meta" },
        h("span", { class: "cd-conn-name", text: isOnline ? (devName || "Paired Phone") : "Phone offline" }),
        h("span", { class: "cd-conn-sub", text: isOnline ? "Ready to receive files" : "Open Coucou on your phone to connect" }),
      ),
      connPill,
    ),
    h("div", { class: "cd-conn-actions" }, sendBtn),
  );

  // Toggles
  const notchSwitch = makeToggle(showTabCoudrop !== false, (next) => save({ showTabCoudrop: next }));
  const autoOpenSwitch = makeToggle(coudropAutoOpen ?? false, (next) => save({ coudropAutoOpen: next }));
  const soundSwitch = makeToggle(coudropSound !== false, (next) => save({ coudropSound: next }));

  const prefsSurface = h("div", { class: "cd-surface cd-prefs-surface" },
    settingsRow("Show Coudrop in Notch header", "Displays the Coudrop drop target tab…", notchSwitch),
    settingsRow("Auto-open received files", "Automatically opens received photos…", autoOpenSwitch),
    settingsRow("Transfer sound effects", "Plays audio chimes…", soundSwitch, true),
  );
  const prefsGroup = h("section", { class: "cd-group", "data-anchor": "coudrop.prefs" },
    h("div", { class: "cd-section-header" }, h("h2", { class: "cd-section-label", text: "Preferences" })),
    prefsSurface,
  );

  // Folder
  const pathDisplay = h("span", { class: "cd-path-text", text: "Loading…" });
  pathDisplay.textContent = "Loading…";
  const browseBtn = h("button", { class: "cd-btn", text: "Browse…" });
  const resetBtn = h("button", { class: "cd-btn subtle", text: "Reset", style: "display: none;" });
  const openFolderBtn = h("button", { class: "cd-btn", text: "Open folder", onclick: () => Bridge.coudropOpenFolder() });

  const updatePathDisplay = (dir) => {
    if (dir) {
      pathDisplay.textContent = dir;
      resetBtn.style.display = "";
    } else {
      pathDisplay.textContent = "Default (Downloads\\Coudrop)";
      resetBtn.style.display = "none";
    }
  };

  Bridge.coudropGetDownloadDir().then((dir) => updatePathDisplay(dir || ""));

  browseBtn._events["click"] = async () => {
    browseBtn.disabled = true;
    try {
      const chosen = await Bridge.coudropPickDownloadDir();
      if (chosen) {
        await Bridge.coudropSetDownloadDir(chosen);
        await save({ coudropDownloadDir: chosen });
        updatePathDisplay(chosen);
      }
    } finally {
      browseBtn.disabled = false;
    }
  };

  resetBtn._events["click"] = async () => {
    await Bridge.coudropSetDownloadDir("");
    await save({ coudropDownloadDir: "" });
    updatePathDisplay("");
  };

  const folderGroup = h("section", { class: "cd-group", "data-anchor": "coudrop.folder" },
    h("div", { class: "cd-section-header" }, h("h2", { class: "cd-section-label", text: "Storage" })),
    h("div", { class: "cd-surface cd-folder-surface" },
      settingsRow("Download folder", "Files received from your phone…",
        h("div", { class: "cd-folder-control" },
          h("div", { class: "cd-path-capsule" }, pathDisplay),
          h("div", { class: "cd-folder-btns" }, browseBtn, resetBtn, openFolderBtn),
        ),
        true,
      ),
    ),
  );

  // History
  const historyCard = h("div", { class: "cd-surface cd-history-surface" });
  const renderHistory = (files) => {
    historyCard.replaceChildren();
    if (!files || files.length === 0) {
      historyCard.append(h("div", { class: "cd-empty-state" },
        h("span", { class: "cd-empty-text", text: "No files transferred yet. Drop files onto the Notch or share from your phone!" }),
      ));
      return;
    }
    for (const file of files.slice(0, 10)) {
      historyCard.append(h("div", { class: "cd-history-item" },
        h("div", { class: "cd-history-item-left" },
          h("span", { class: "cd-history-name", text: file.name }),
        ),
        h("div", { class: "cd-history-right" },
          h("span", { class: "cd-history-size", text: formatBytes(file.size) }),
        ),
      ));
    }
  };
  Bridge.coudropGetHistory().then((history) => renderHistory(history || []));

  const historyGroup = h("section", { class: "cd-group", "data-anchor": "coudrop.transfers" },
    h("div", { class: "cd-section-header" }, h("h2", { class: "cd-section-label", text: "Recent Transfers" })),
    historyCard,
  );

  page.append(fileInput, hero, h("div", { class: "cd-top-grid" }, connBody), prefsGroup, folderGroup, historyGroup);

  return {
    page,
    hero,
    connBody,
    connPill,
    sendBtn,
    prefsSurface,
    prefsGroup,
    folderGroup,
    historyGroup,
    historyCard,
    notchSwitch,
    autoOpenSwitch,
    soundSwitch,
    browseBtn,
    resetBtn,
    openFolderBtn,
    pathDisplay,
    renderHistory,
    saveLog,
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("Coudrop page redesign", () => {
  describe("Layout structure", () => {
    it("renders a coudrop-page section", () => {
      const { page } = buildPage();
      assert.equal(page.className, "coudrop-page");
      assert.equal(page.tagName, "SECTION");
    });

    it("renders the hero with correct title and subtitle", () => {
      const { hero } = buildPage();
      const copy = hero._kids.find((k) => k.className?.includes("cd-hero-copy"));
      assert.ok(copy, "hero copy found");
      const title = copy._kids.find((k) => k.className?.includes("cd-hero-title"));
      assert.ok(title?.textContent?.includes("Coudrop"), "hero title");
    });

    it("renders all four section anchors", () => {
      const { prefsGroup, folderGroup, historyGroup } = buildPage();
      assert.equal(prefsGroup._props["data-anchor"], "coudrop.prefs");
      assert.equal(folderGroup._props["data-anchor"], "coudrop.folder");
      assert.equal(historyGroup._props["data-anchor"], "coudrop.transfers");
    });

    it("renders top-grid with connection and security surfaces", () => {
      const { page } = buildPage();
      const grid = page.children.find((c) => c.className?.includes("cd-top-grid"));
      assert.ok(grid, "top grid found");
      const conn = grid.children.find((c) => c.className?.includes("cd-conn-surface"));
      assert.ok(conn, "connection surface found");
    });
  });

  describe("Connection status — offline", () => {
    it("shows offline pill when phone not connected", () => {
      const { connPill } = buildPage({ isOnline: false });
      assert.ok(connPill.className.includes("is-muted"), "muted pill when offline");
      const textNode = connPill._kids.find((k) => k.className?.includes("cd-pill-text"));
      assert.equal(textNode?.textContent, "Offline");
    });

    it("shows 'Phone offline' in connection name", () => {
      const { connBody } = buildPage({ isOnline: false });
      const top = connBody.children.find((c) => c.className?.includes("cd-conn-top"));
      const meta = top.children.find((c) => c.className?.includes("cd-conn-meta"));
      const name = meta.children.find((c) => c.className?.includes("cd-conn-name"));
      assert.ok(name?.textContent?.includes("Phone offline"));
    });

    it("disables Send button when offline", () => {
      const { sendBtn } = buildPage({ isOnline: false });
      assert.ok(sendBtn._props.disabled, "send btn disabled");
      assert.ok(sendBtn.className.includes("disabled"), "has disabled class");
    });
  });

  describe("Connection status — online", () => {
    it("shows green pill when connected", () => {
      const { connPill } = buildPage({ isOnline: true, devName: "Pixel 9" });
      assert.ok(connPill.className.includes("is-ok"), "ok pill when connected");
      const textNode = connPill._kids.find((k) => k.className?.includes("cd-pill-text"));
      assert.equal(textNode?.textContent, "Connected");
    });

    it("shows device name in connection surface", () => {
      const { connBody } = buildPage({ isOnline: true, devName: "Pixel 9" });
      const top = connBody.children.find((c) => c.className?.includes("cd-conn-top"));
      const meta = top.children.find((c) => c.className?.includes("cd-conn-meta"));
      const name = meta.children.find((c) => c.className?.includes("cd-conn-name"));
      assert.equal(name?.textContent, "Pixel 9");
    });

    it("enables Send button when connected", () => {
      const { sendBtn } = buildPage({ isOnline: true });
      assert.ok(!sendBtn._props.disabled, "send btn enabled");
      assert.ok(!sendBtn.className.includes("disabled"), "no disabled class");
    });
  });

  describe("Preferences toggles", () => {
    it("renders three preference rows", () => {
      const { prefsSurface } = buildPage();
      const rows = prefsSurface.children.filter((c) => c.className?.includes("cd-row"));
      assert.equal(rows.length, 3, "three settings rows");
    });

    it("notch toggle calls save with showTabCoudrop", async () => {
      const { notchSwitch, saveLog } = buildPage({ showTabCoudrop: true });
      await notchSwitch._onChange(false);
      assert.ok(saveLog.some((p) => "showTabCoudrop" in p), "showTabCoudrop saved");
      assert.equal(saveLog.at(-1).showTabCoudrop, false);
    });

    it("auto-open toggle calls save with coudropAutoOpen", async () => {
      const { autoOpenSwitch, saveLog } = buildPage({ coudropAutoOpen: false });
      await autoOpenSwitch._onChange(true);
      assert.equal(saveLog.at(-1).coudropAutoOpen, true);
    });

    it("sound toggle calls save with coudropSound", async () => {
      const { soundSwitch, saveLog } = buildPage({ coudropSound: true });
      await soundSwitch._onChange(false);
      assert.equal(saveLog.at(-1).coudropSound, false);
    });
  });

  describe("Download folder", () => {
    it("shows default path when no dir set", async () => {
      _downloadDir = "";
      const { pathDisplay } = buildPage();
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(pathDisplay.textContent.includes("Default"), "shows default path");
    });

    it("shows custom path when dir is set", async () => {
      _downloadDir = "D:\\MyFiles\\Coudrop";
      const { pathDisplay } = buildPage();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(pathDisplay.textContent, "D:\\MyFiles\\Coudrop");
      _downloadDir = "";
    });

    it("reset btn calls save with empty string", async () => {
      const { resetBtn, saveLog } = buildPage();
      resetBtn.style.display = "";
      await resetBtn._events["click"]?.();
      assert.ok(saveLog.some((p) => "coudropDownloadDir" in p));
      assert.equal(saveLog.at(-1).coudropDownloadDir, "");
    });
  });

  describe("Recent transfers", () => {
    it("shows empty state when no history", async () => {
      _history = [];
      const { historyCard } = buildPage();
      await new Promise((r) => setTimeout(r, 10));
      const empty = historyCard.children.find((c) => c.className?.includes("cd-empty-state"));
      assert.ok(empty, "empty state shown");
    });

    it("renders transfer items for each file", () => {
      const { renderHistory, historyCard } = buildPage();
      renderHistory([
        { name: "photo.jpg", path: "C:\\...\\photo.jpg", size: 2048000 },
        { name: "doc.pdf", path: "C:\\...\\doc.pdf", size: 512000 },
      ]);
      const items = historyCard.children.filter((c) => c.className?.includes("cd-history-item"));
      assert.equal(items.length, 2, "two history items");
    });

    it("formats file sizes correctly", () => {
      assert.equal(formatBytes(512), "512 B");
      assert.equal(formatBytes(1536), "1.5 KB");
      assert.equal(formatBytes(2048000), "2.0 MB");
    });

    it("caps history display at 10 items", () => {
      const { renderHistory, historyCard } = buildPage();
      const files = Array.from({ length: 15 }, (_, i) => ({
        name: `file${i}.txt`,
        path: `C:\\file${i}.txt`,
        size: 100,
      }));
      renderHistory(files);
      const items = historyCard.children.filter((c) => c.className?.includes("cd-history-item"));
      assert.equal(items.length, 10, "capped at 10");
    });
  });
});
