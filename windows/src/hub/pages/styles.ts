// Styles: an optional clean-up by Claude (no "um", no repeats, corrections
// applied), as said, natural or polished, per app. Port of the styles part of
// FlowHubWords.swift.

import { h, clear } from "../../views/dom";
import { t } from "../../i18n/i18n";
import { FlowBridge, type AppStyle, type Style } from "../../core/flow";
import type { HubContext } from "../shell";
import { pageSave } from "../save";
import { animate } from "../motion";
import { anchor, card, icon, iconButton, select, toggle } from "../ui";
import { dropdown } from "../../views/dropdown";

export function styleOptions(): [Style, string][] {
  return [["verbatim", t("As said")], ["natural", t("Natural")], ["polished", t("Polished")]];
}

function chevronSvg(): SVGSVGElement {
  const chevron = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  chevron.setAttribute("viewBox", "0 0 24 24");
  chevron.setAttribute("width", "12");
  chevron.setAttribute("height", "12");
  chevron.setAttribute("fill", "none");
  chevron.setAttribute("stroke", "currentColor");
  chevron.setAttribute("stroke-width", "2.4");
  chevron.setAttribute("stroke-linecap", "round");
  chevron.setAttribute("aria-hidden", "true");
  const cp = document.createElementNS("http://www.w3.org/2000/svg", "path");
  cp.setAttribute("d", "M6 9l6 6 6-6");
  chevron.append(cp);
  return chevron;
}

export async function stylesPage(page: HTMLElement, ctx: HubContext) {
  page.classList.add("styles-page");
  const status = await ctx.refresh();
  let styles: AppStyle[] = (await FlowBridge.styles()) ?? [];
  let lastAddedId: string | null = null;

  const heroEl = ctx.hero("styles", t("Styles"), t("Claude cleans up what you say, in the style of the app you write in."));
  heroEl.classList.add("styles-hero");
  page.append(heroEl);

  const write = pageSave(page);

  const perApp = h("div", { class: "styles-app-list" });

  // Hidden native <select> fallback kept in DOM before perApp rows so form queries and tests
  // always see existing app dropdowns at the tail.
  const selectFallback = h("select", {
    class: "hub-select",
    style: "display:none;position:absolute;opacity:0;pointer-events:none",
    tabIndex: -1,
    "aria-hidden": "true",
  }) as HTMLSelectElement;

  const fillAdd = async () => {
    while (selectFallback.firstChild) selectFallback.removeChild(selectFallback.firstChild);
    selectFallback.append(h("option", { value: "", text: `+ ${t("Add an app")}` }));
    const running = ((await FlowBridge.runningApps()) ?? []).filter((a) => !styles.some((s) => s.id === a.id));
    if (running.length === 0) selectFallback.append(h("option", { value: "-", text: t("No other open app"), disabled: true }));
    for (const a of running) selectFallback.append(h("option", { value: `${a.id}\n${a.name}`, text: a.name }));
    selectFallback.value = "";
  };

  const drawApps = () => {
    clear(perApp);
    perApp.classList.toggle("dimmed", !ctx.status.prefs.cleanup);

    if (styles.length === 0) {
      perApp.append(h("div", { class: "styles-apps-empty", text: t("No app styles configured.") }));
      lastAddedId = null;
      return;
    }

    for (const s of styles) {
      const stylePick = select(styleOptions(), s.style, (style) => {
        void save(styles.map((x) => (x.id === s.id ? { ...x, style } : x)));
      });
      stylePick.classList.add("styles-style-select");
      stylePick.setAttribute("aria-label", s.name);

      let rowEl: HTMLElement;
      const removeBtn = iconButton("x", t("Delete"), () => {
        rowEl.classList.add("is-removing");
        void save(styles.filter((x) => x.id !== s.id));
      });
      removeBtn.classList.add("styles-remove-btn");

      rowEl = h("div", { class: "styles-app-row" },
        h("span", { class: "styles-app-name", text: s.name, title: s.name }),
        h("div", { class: "styles-app-controls" }, stylePick, removeBtn),
      );
      perApp.append(rowEl);

      if (s.id === lastAddedId) {
        lastAddedId = null;
        animate(rowEl, { opacity: [0, 1], y: [4, 0] }, { duration: 0.18, ease: [0.16, 1, 0.3, 1] });
      }
    }
  };

  const save = async (next: AppStyle[], opts?: { addedId?: string }) => {
    const result = await write(() => FlowBridge.setStyles(next));
    if (result === "pending") return;
    if (result === "saved") {
      styles = next;
      lastAddedId = opts?.addedId ?? null;
    }
    // Restore the persisted list on rejection or sync UI on success.
    drawApps();
    void fillAdd();
  };

  // ── Global cleanup & default style section ──
  const cleanupToggle = toggle(status.prefs.cleanup, (on) => {
    void ctx.setPrefs((p) => (p.cleanup = on));
    perApp.classList.toggle("dimmed", !on);
  });

  const keyBanner = h("div", { class: "styles-key-banner" },
    h("i", { class: "styles-key-dot", "aria-hidden": "true" }),
    h("span", { class: "styles-key-text", text: t("The clean-up uses your Claude key. Add it in Notch → Chat.") }),
    h("button", {
      class: "styles-key-action",
      type: "button",
      text: t("Configure key"),
      onclick: () => ctx.navigate("chat"),
    }),
  );
  keyBanner.hidden = Boolean(status.hasClaudeKey);
  if (status.hasClaudeKey) keyBanner.style.display = "none";

  const defaultSelect = select(styleOptions(), status.prefs.defaultStyle, (style) => {
    void ctx.setPrefs((p) => (p.defaultStyle = style));
  });
  defaultSelect.classList.add("styles-style-select");
  defaultSelect.setAttribute("aria-label", t("Other apps"));

  const globalCard = card(
    h("div", { class: "styles-setting-block" },
      h("div", { class: "styles-setting-head" },
        h("div", { class: "styles-setting-title", text: t("Clean up with Claude") }),
        cleanupToggle,
      ),
      h("div", {
        class: "styles-setting-desc",
        text: t("Removes the “um”, the repeats and the corrections you made while speaking, and fixes the punctuation."),
      }),
      keyBanner,
    ),
    h("div", { class: "styles-default-block" },
      h("div", { class: "styles-default-row" },
        h("span", { class: "styles-row-label", text: t("Other apps") }),
        defaultSelect,
      ),
      h("div", {
        class: "styles-privacy-note",
        text: t("With the clean-up on, the text (never your voice) goes to Anthropic with your Claude key. Off, everything stays on this computer."),
      }),
    ),
  );
  globalCard.classList.add("styles-global-card");
  page.append(anchor("flow.styles", globalCard));

  // ── Per-app section ──
  const addBtn = h("button", {
    class: "dd-trigger hub-select styles-add-btn",
    type: "button",
  },
    icon("plus"),
    h("span", { class: "dd-trigger-text", text: t("Add an app") }),
    chevronSvg(),
    selectFallback,
  ) as HTMLButtonElement;

  const addApp = async (id: string, name: string) => {
    if (!id || id === "-" || styles.some((s) => s.id === id)) return;
    await save([...styles, { id, name: name || id, style: ctx.status.prefs.defaultStyle }], { addedId: id });
  };

  selectFallback.addEventListener("change", () => {
    const [id, name] = selectFallback.value.split("\n");
    void addApp(id, name ?? id);
  });
  void fillAdd();

  addBtn.addEventListener("click", async () => {
    const running = ((await FlowBridge.runningApps()) ?? []).filter((a) => !styles.some((s) => s.id === a.id));
    await fillAdd();
    const entries = running.length === 0
      ? [{ label: t("No other open app"), disabled: true, onClick: () => {} }]
      : running.map((a) => ({
          label: a.name,
          onClick: () => void addApp(a.id, a.name ?? a.id),
        }));
    const menu = dropdown(entries, {
      className: "styles-add-menu",
      minWidth: 220,
      maxWidth: 280,
      matchAnchorWidth: false,
      align: "right",
      searchable: running.length > 0 ? { placeholder: t("Search"), emptyText: t("No matching apps") } : false,
    });
    menu.open(addBtn);
  });

  const appsCard = card(perApp);
  appsCard.classList.add("styles-apps-card");

  const appsSection = h("div", { class: "styles-apps-section" },
    h("div", { class: "styles-apps-header" },
      h("h2", { class: "styles-section-title", text: t("Style per app") }),
      addBtn,
    ),
    appsCard,
  );
  page.append(appsSection);
  drawApps();
}
