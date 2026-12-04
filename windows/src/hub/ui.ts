// Small pieces the Coucou window's pages are drawn with: icons, rows, cards,
// switches, segmented controls. Same look as the Mac's (FlowHub.swift).

import { h } from "../views/dom";
import { dropdownSelect, type DropdownSelect } from "../views/dropdown";
import { animate, MACOS_JELLY } from "./motion";
import { t } from "../i18n/i18n";
import { Sound } from "../core/sound";
import type { FlowKeyId } from "../core/flow";

/** Stroke icons on a 24×24 grid, standing in for the Mac's SF Symbols. */
export const HUB_ICONS: Record<string, string> = {
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3",
  record: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  chart: "M5 20v-7M10 20V6M15 20v-9M20 20V9",
  book: "M5 4.5h10a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3V4.5zM5 17a3 3 0 0 1 3-3h10",
  bolt: "M13 3 5 13h6l-1 8 8-10h-6l1-8z",
  text: "M3.5 18 8 6l4.5 12M5 14h6M17.5 11a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zM20.3 10.8V18",
  sliders: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7",
  shirt: "M9 4 4 7l2.5 3L8 9v11h8V9l1.5 1L20 7l-5-3a3 3 0 0 1-6 0z",
  palette: "M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2zM8.5 7.5h.01M13.5 6.5h.01M17.5 10.5h.01M6.5 12.5h.01",
  grid: "M4.5 4.5h6v6h-6zM13.5 4.5h6v6h-6zM4.5 13.5h6v6h-6zM13.5 13.5h6v6h-6z",
  terminal: "M3.5 5.5h17v13h-17zM7 10l3 2.5L7 15M12.5 15H17",
  chat: "M4 5.5h16v10H10l-4 3.5v-3.5H4z",
  puzzle: "M9 4h4v2a1.8 1.8 0 1 0 3.6 0V4H20v5.5h-2a1.8 1.8 0 1 0 0 3.6h2V20h-5.5v-2a1.8 1.8 0 1 0-3.6 0v2H4v-6.4h2a1.8 1.8 0 1 0 0-3.6H4V4h5z",
  phone: "M8 2.8h8a1.6 1.6 0 0 1 1.6 1.6v15.2a1.6 1.6 0 0 1-1.6 1.6H8a1.6 1.6 0 0 1-1.6-1.6V4.4A1.6 1.6 0 0 1 8 2.8zM11 18h2",
  wave: "M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4",
  keyboard: "M3 6.5h18v11H3zM6.5 10h1M10 10h1M13.5 10h1M17 10h.5M7 14h10",
  copy: "M8.5 8.5h11v11.5h-11zM5 15.5V4h11",
  trash: "M5 7h14M10 4h4M7 7l1 13h8l1-13M10 11v6M14 11v6",
  x: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  plus: "M12 5v14M5 12h14",
  pencil: "M4.5 19.5l4-1 10.5-10.5-3-3L5.5 15.5l-1 4z",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
  check: "M5 12.5 9.5 17 19 7.5",
  dots: "M6 12h.01M12 12h.01M18 12h.01",
  lock: "M6.5 11h11v9h-11zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  window: "M3.5 5h17v14h-17zM3.5 9h17",
  tray: "M3.5 13.5 6 5h12l2.5 8.5V19h-17zM3.5 13.5h5a3.5 3.5 0 0 0 7 0h5",
  filter: "M4 7h16M7 12h10M10 17h4",
  nosign: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM6 6l12 12",
  star: "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z",
  door: "M6 20.5V4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5v16M3.5 20.5h17M14.5 12v.5",
  search: "M10.5 3a7.5 7.5 0 0 1 5.96 12.06l4.24 4.24-1.4 1.4-4.24-4.24A7.5 7.5 0 1 1 10.5 3zm0 2a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z",
};

export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", HUB_ICONS[name] ?? "");
  svg.append(path);
  return svg;
}

export function iconButton(name: string, title: string, onclick: () => void): HTMLElement {
  const b = h("button", { class: "hub-icon", title, "aria-label": title, onclick });
  b.append(icon(name));
  return b;
}

export function label(text: string): HTMLElement {
  return h("div", { class: "hub-label", text });
}

export function card(...children: (HTMLElement | null | false)[]): HTMLElement {
  const el = h("div", { class: "hub-card" });
  for (const c of children) if (c) el.append(c);
  return el;
}

/** Sets a data-anchor on an element so settings search can scroll to it and glow. */
export function anchor<T extends HTMLElement>(id: string, el: T): T {
  el.dataset.anchor = id;
  return el;
}

export function divider(): HTMLElement {
  return h("div", { class: "hub-divider" });
}

export function row(title: string, detail: string | null, ...trailing: (HTMLElement | null)[]): HTMLElement {
  const text = h("div", { class: "text" }, h("div", { class: "title", text: title }));
  if (detail) text.append(h("div", { class: "detail", text: detail }));
  const el = h("div", { class: "hub-row" }, text);
  for (const t of trailing) if (t) el.append(t);
  return el;
}

export function keycap(text: string): HTMLElement {
  return h("span", { class: "hub-keycap", text });
}

export function button(text: string, onclick: () => void, kind: "" | "primary" | "danger" = "", small = false): HTMLButtonElement {
  return h("button", {
    class: ["hub-btn", kind, small ? "small" : ""].filter(Boolean).join(" "),
    text,
    onclick,
  }) as HTMLButtonElement;
}

/** The settings window's switch, matching Apple spring physics. */
export function toggle(on: boolean, onChange: (v: boolean) => void): HTMLElement {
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

/**
 * Apple-grade Liquid Glass Segmented Control with buttery smooth jelly physics
 * and a sliding specular thumb indicator matching macOS Sequoia System Settings.
 */
export function segmented<T extends string>(options: [T, string][], value: T, onChange: (v: T) => void): HTMLElement {
  const el = h("div", { class: "hub-segmented", role: "radiogroup" });
  const indicator = h("div", { class: "hub-segmented-indicator" });
  el.append(indicator);

  const buttons = new Map<T, HTMLButtonElement>();
  let currentValue = value;
  let initialized = false;
  let lastX = 0;

  function updateIndicator(animated = true) {
    const activeBtn = buttons.get(currentValue);
    if (!activeBtn) return;

    const targetX = activeBtn.offsetLeft;
    const targetW = activeBtn.offsetWidth;

    // In mock DOM / non-visual test environments where layout hasn't computed
    if (typeof targetW !== "number" || targetW <= 0) {
      return;
    }

    el.classList.add("has-indicator");
    indicator.style.width = `${targetW}px`;

    if (!initialized || !animated) {
      indicator.style.transform = `translateX(${targetX}px)`;
      indicator.style.opacity = "1";
      initialized = true;
      lastX = targetX;
      return;
    }

    const dx = targetX - lastX;
    lastX = targetX;

    // Dynamic horizontal inertia squash & stretch
    const stretch = Math.min(1.16, 1 + Math.abs(dx) * 0.0009);
    const squish = Math.max(0.91, 1 - Math.abs(dx) * 0.0005);

    animate(
      indicator,
      {
        x: targetX,
        width: targetW,
        scaleX: dx !== 0 ? [1, stretch, 0.985, 1] : 1,
        scaleY: dx !== 0 ? [1, squish, 1.015, 1] : 1,
        opacity: 1,
      },
      MACOS_JELLY.indicator
    );

    // Subtle tactile pop on active text
    animate(
      activeBtn,
      { scale: [0.97, 1.03, 1] },
      MACOS_JELLY.snappy
    );
  }

  for (const [id, text] of options) {
    const isCurrent = id === value;
    const b = h("button", {
      class: `hub-segmented-item ${isCurrent ? "on" : ""}`,
      text,
      type: "button",
      role: "radio",
      "aria-checked": String(isCurrent),
    }) as HTMLButtonElement;

    b.addEventListener("click", () => {
      if (currentValue === id) return;
      currentValue = id;
      for (const other of el.querySelectorAll("button")) {
        const active = other === b;
        other.classList.toggle("on", active);
        other.setAttribute("aria-checked", String(active));
      }
      updateIndicator(true);
      Sound.resume();
      Sound.play("blip");
      onChange(id);
    });

    buttons.set(id, b);
    el.append(b);
  }

  // Initial layout synchronization
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      updateIndicator(false);
      setTimeout(() => updateIndicator(false), 50);
    });
  }

  // Recalibrate on container resize to stay pixel-locked
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      if (initialized) updateIndicator(false);
    });
    ro.observe(el);
  }

  return el;
}

export function select<T extends string>(options: [T, string][], value: T, onChange: (v: T) => void): DropdownSelect<T> {
  return dropdownSelect(options, value, onChange, { class: "hub-select" });
}

/** One key of a shortcut, as it is printed on the keyboard. */
export function codeLabel(code: string, platform: "windows" | "linux" = "windows"): string {
  if (code.startsWith("Control")) return "Ctrl";
  if (code.startsWith("Alt")) return "Alt";
  if (code.startsWith("Shift")) return "Shift";
  if (code.startsWith("Meta")) return platform === "windows" ? "Win" : "Super";
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  const named: Record<string, string> = {
    Space: t("Space"), Backquote: "`", Insert: "Inser", Pause: "Pause", ScrollLock: "Scroll Lock",
    CapsLock: "Caps Lock", ContextMenu: "Menu",
  };
  return named[code] ?? code;
}

/** "Right Ctrl", "Ctrl + Win", "Alt + Shift + F"… */
export function keyLabel(key: FlowKeyId, platform: "windows" | "linux" = "windows"): string {
  if (key.startsWith("custom:")) {
    const codes = key.slice(7).split("+").filter(Boolean);
    if (codes.length === 0) return t("Right {0}", { 0: "Ctrl" });
    // One modifier alone keeps its side, as the other choices do.
    if (codes.length === 1 && /(Left|Right)$/.test(codes[0])) {
      const side = codes[0].endsWith("Left") ? t("Left {0}", { 0: codeLabel(codes[0], platform) }) : t("Right {0}", { 0: codeLabel(codes[0], platform) });
      return side;
    }
    return codes.map((c) => codeLabel(c, platform)).join(" + ");
  }
  switch (key) {
    case "right_alt":
      return t("Right {0}", { 0: "Alt" });
    case "right_shift":
      return t("Right {0}", { 0: "Shift" });
    case "left_ctrl":
      return t("Left {0}", { 0: "Ctrl" });
    case "left_alt":
      return t("Left {0}", { 0: "Alt" });
    case "left_shift":
      return t("Left {0}", { 0: "Shift" });
    case "left_ctrl_super":
      return platform === "windows" ? "Ctrl + Win" : "Ctrl + Super";
    case "wayland":
      // Held by the desktop (GlobalShortcuts portal): the keys Coucou suggests.
      return "Ctrl+Alt+V";
    default:
      return t("Right {0}", { 0: "Ctrl" });
  }
}

/** The key written as keycaps: "Right Ctrl" twice for hands-free. */
export function keyKeycap(key: FlowKeyId, platform: "windows" | "linux", twice = false): HTMLElement {
  const label = keyLabel(key, platform);
  // A shortcut of several keys twice in a row reads better as "×2".
  return keycap(twice ? (label.includes(" + ") ? `${label} ×2` : `${label} ${label}`) : label);
}

/** A number written the way the language writes it. */
export function number(n: number, digits = 0): string {
  try {
    return new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumFractionDigits: digits }).format(n);
  } catch {
    return String(Math.round(n));
  }
}

/** 36 800 → "36.8 k": short numbers for the stat cards. */
export function shortCount(n: number): string {
  if (n < 10_000) return number(n);
  const k = n / 1000;
  return `${number(k >= 100 ? Math.round(k) : Math.round(k * 10) / 10, 1)} k`;
}
