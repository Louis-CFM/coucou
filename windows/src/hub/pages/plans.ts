// Coucou › Plans: the offers as cards, a comparison table and the questions people ask before
// they pay. Port of PlanComparison.swift. The prices come from the Cloud (`brain cloud status`),
// never from the app; paying goes through Stripe in the browser, after a GitHub sign-in when
// needed. The Mac's words, with « your PC » where the Mac says « your Mac ».

import { h, clear } from "../../views/dom";
import { t } from "../../i18n/i18n";
import { Bridge } from "../../core/bridge";
import { Brain, money, type CloudPlan, type CloudStatus } from "../../core/brain";
import type { HubContext } from "../shell";
import { icon } from "../ui";
import { errorCard, loading, withBrain } from "./brain-setup";
import { signIn } from "./mochis";

const CENTS_PER_RUN = 25;

function tint(id: string): string {
  switch (id) {
    case "free":
      return "#34D399";
    case "byok":
      return "#60A5FA";
    case "max":
      return "#F5A524";
    default:
      return "#C084FC";
  }
}

function planName(id: string): string {
  switch (id) {
    case "free":
      return t("Free");
    case "byok":
      return "Cloud";
    case "solo":
      return "Solo";
    case "pro":
      return "Pro";
    case "max":
      return "Max";
    default:
      return id;
  }
}

function planSub(id: string): string {
  switch (id) {
    case "free":
      return t("Everything on your PC, for good");
    case "byok":
      return t("Mochis at night, on your own key");
    case "solo":
      return t("AI included, for a couple of Mochis");
    case "pro":
      return t("AI included, for a full team");
    case "max":
      return t("The most AI, for Mochis that never stop");
    default:
      return "";
  }
}

function whoPays(p: CloudPlan): string {
  if (p.id === "free") return t("Runs on your PC");
  return p.credits !== null ? t("AI included") : t("Your Anthropic key");
}

function runs(p: CloudPlan): number | null {
  return p.credits === null ? null : Math.max(1, Math.floor(p.credits / CENTS_PER_RUN));
}

function lang(): string | undefined {
  return document.documentElement.lang || undefined;
}

function bullets(p: CloudPlan): [string, string][] {
  switch (p.id) {
    case "free":
      return [["window", t("The notch, your agents, Flow, the Notetaker")], ["brain", t("Memory and Mochis, while your PC is on")], ["check", t("Free and open source")]];
    case "byok":
      return [["cloud", t("Up to {0} Mochis in the Cloud", { 0: p.mochis })], ["lock", t("Your Anthropic key: you pay Anthropic directly")],
        ["people", t("Team leads, PR Triage and your chats stay on your PC")], ["x", t("Cancel anytime")]];
    default:
      return [["cloud", t("Up to {0} Mochis in the Cloud", { 0: p.mochis })], ["sparkles", t("{0} of AI credits each month", { 0: money(p.credits ?? 0, p.currency, lang()) })],
        ["repeat", t("About {0} Mochi runs a month", { 0: runs(p) ?? 0 })], ["check", t("No key to set up")]];
  }
}

export async function plansPage(page: HTMLElement, ctx: HubContext) {
  page.append(ctx.hero("plans", t("Plans"),
    t("A Mochi is an agent that wakes up on its own and reports to you. Everything on your PC stays free and open source; the Cloud keeps your Mochis working while the PC sleeps.")));
  if (!(await withBrain(page, () => ctx.navigate("plans")))) return;
  const body = h("div", { class: "plans" }, loading());
  page.append(body);
  let st: CloudStatus;
  try {
    st = await Brain.json<CloudStatus>(["cloud", "status", "--json"]);
  } catch {
    clear(body);
    body.append(errorCard(t("Couldn't read the Cloud's state. Is brain installed and up to date?"), () => ctx.navigate("plans")));
    return;
  }
  clear(body);
  if (!st.plans.length) {
    body.append(errorCard(t("Couldn't read the Cloud's state. Is brain installed and up to date?"), () => ctx.navigate("plans")));
    return;
  }
  const current = st.plan?.plan ?? "free";
  const billing = st.plan?.billing === true;
  const isCurrent = (p: CloudPlan) => p.id === current || (current === "comp" && p.id === "byok");
  const notice = h("div", { class: "hub-note brain-error" });

  const manage = async () => {
    try {
      const r = await Brain.json<{ url?: string; error?: string }>(["cloud", "billing", "--json"]);
      if (r.url) void Bridge.openUrl(r.url);
      else notice.textContent = r.error ?? t("Couldn't read the Cloud's state. Is brain installed and up to date?");
    } catch (err) {
      notice.textContent = (err as Error).message;
    }
  };

  const choose = async (p: CloudPlan, b: HTMLButtonElement) => {
    b.disabled = true;
    notice.textContent = "";
    if (!st.signedIn && !(await signIn(body, null, () => undefined))) {
      b.disabled = false;
      return;
    }
    try {
      const r = await Brain.json<{ url?: string; error?: string }>(["cloud", "subscribe", "--plan", p.id, "--json"]);
      if (!r.url) {
        notice.textContent = r.error ?? t("Couldn't read the Cloud's state. Is brain installed and up to date?");
        b.disabled = false;
        return;
      }
      void Bridge.openUrl(r.url);
    } catch (err) {
      notice.textContent = (err as Error).message;
      b.disabled = false;
      return;
    }
    // Stripe is open in the browser: wait for its word.
    body.prepend(loading(t("Waiting for Stripe…")));
    for (let i = 0; i < 200 && page.isConnected; i++) {
      await new Promise((r) => window.setTimeout(r, 3000));
      try {
        const now = await Brain.json<CloudStatus>(["cloud", "status", "--json"]);
        if (now.plan?.entitled) break;
      } catch { /* try again */ }
    }
    if (page.isConnected) ctx.navigate("plans");
  };

  const cta = (text: string, color: string, filled: boolean, onclick?: (b: HTMLButtonElement) => void) => {
    const b = h("button", { class: filled ? "plan-cta filled" : "plan-cta", style: `--c:${color}`, text }) as HTMLButtonElement;
    if (onclick) b.addEventListener("click", () => onclick(b));
    else b.disabled = true;
    return b;
  };

  const planCard = (p: CloudPlan) => {
    const color = tint(p.id);
    const mine = isCurrent(p);
    const lit = mine || (p.id === "byok" && current === "free");
    let action: HTMLElement;
    if (!p.available) action = cta(t("Soon"), "#6B7079", false);
    else if (p.id === "free") action = mine ? cta(t("Your plan"), color, false)
      : billing && current !== "comp" ? cta(t("Manage"), color, false, () => void manage()) : h("div", {});
    else if (mine) action = billing && current !== "comp" ? cta(t("Manage"), color, false, () => void manage()) : cta(t("Your plan"), color, false);
    else action = cta(t("Choose"), color, true, (b) => void choose(p, b));
    return h("div", { class: ["plan-card", lit ? "lit" : "", p.available ? "" : "soon"].filter(Boolean).join(" "), style: `--c:${color}` },
      h("div", { class: "plan-head" },
        h("span", { class: "plan-name", text: planName(p.id) }),
        mine ? h("span", { class: "plan-tag", text: t("Current") }) : !p.available ? h("span", { class: "plan-tag muted", text: t("Soon") }) : null),
      h("div", { class: "plan-sub", text: planSub(p.id) }),
      h("div", { class: "plan-who" }, icon(p.id === "free" ? "window" : p.credits !== null ? "sparkles" : "lock"), h("span", { text: whoPays(p) })),
      h("div", { class: "plan-price" },
        h("span", { class: "plan-amount", text: money(p.monthly, p.currency, lang()) }),
        p.monthly > 0 ? h("span", { class: "hub-note", text: t("/ month") }) : null),
      h("div", { class: "hub-note plan-yearly", text: p.yearly ? t("or {0} a year", { 0: money(p.yearly, p.currency, lang()) }) : " " }),
      h("div", { class: "plan-rule" }),
      h("div", { class: "plan-bullets" }, ...bullets(p).map(([ic, text]) => h("div", { class: "plan-bullet" }, icon(ic), h("span", { text })))),
      h("div", { class: "spacer" }),
      action);
  };

  body.append(notice, h("div", { class: "plan-cards" }, ...st.plans.map(planCard)),
    h("div", { class: "hub-note plan-step", text: t("Payment on Stripe, in your browser: Coucou never sees your card. Cancel in one click.") }));

  // The comparison.
  type Cell = true | false | string;
  const paid = (p: CloudPlan) => p.id !== "free";
  const rows: [string, Cell[]][] = [
    [t("Everything on your PC (notch, agents, Flow, Memory, Mochis)"), st.plans.map(() => true)],
    [t("Free and open source app"), st.plans.map(() => true)],
    [t("Works while your PC sleeps"), st.plans.map(paid)],
    [t("Mochis in the Cloud"), st.plans.map((p) => (paid(p) ? String(p.mochis) : "—"))],
    [t("AI credits each month"), st.plans.map((p) => (p.credits !== null ? money(p.credits, p.currency, lang()) : p.id === "free" ? "—" : t("Your key")))],
    [t("Mochi runs a month (about)"), st.plans.map((p) => { const n = runs(p); return n !== null ? `≈ ${n}` : p.id === "free" ? "—" : t("Your key"); })],
    [t("No AI key to set up"), st.plans.map((p) => p.credits !== null)],
    [t("Team leads, PR Triage, Telegram"), st.plans.map(() => t("On your PC"))],
    [t("Yearly price"), st.plans.map((p) => (p.yearly ? money(p.yearly, p.currency, lang()) : "—"))],
    [t("Cancel anytime"), st.plans.map((p) => (paid(p) ? true : "—"))],
  ];
  const table = h("div", { class: "plan-table", style: `--n:${st.plans.length}` },
    h("div", { class: "plan-tr head" }, h("div", {}), ...st.plans.map((p) => h("div", { style: `color:${tint(p.id)}`, text: planName(p.id) }))),
    ...rows.map(([title, cells]) => h("div", { class: "plan-tr" }, h("div", { class: "plan-th", text: title }),
      ...cells.map((c, j) => h("div", { style: `--c:${tint(st.plans[j].id)}` },
        c === true ? icon("check") : c === false ? h("span", { class: "plan-no" }, icon("x")) : h("span", { text: c }))))));
  body.append(h("h3", { class: "plan-h", text: t("Compare the plans") }), table);

  // The questions.
  const faq: [string, string][] = [
    [t("What stays free?"), t("Everything on your PC: the notch, your agents, Flow, the Notetaker, Memory, and the Mochis while your PC is awake. Coucou is free and open source, for good.")],
    [t("What does the Cloud add?"), t("Your Mochis keep working while your PC sleeps or is closed. What they did waits for you in Coucou when you come back.")],
    [t("What are AI credits?"), t("They pay for the AI your Mochis use in the Cloud, so there's no key to set up. Each plan with AI included gives you an amount every month.")],
    [t("How do I pay, and can I cancel?"), t("Payment goes through Stripe, in your browser: Coucou never sees your card. Cancel anytime from Manage; your plan runs until the end of the month you paid for.")],
    [t("Why are some plans « Soon »?"), t("The plans with AI included open once their costs are measured. Until then, the Cloud runs on your own Anthropic key.")],
    [t("What is a Mochi, and what runs in the Cloud?"), t("A Mochi is an agent that wakes up on its own (a time, a new PR, a failed CI, a site that falls), does its job and reports to you; nothing is posted without your click. In the Cloud go the Mochis that work on your repositories, on a schedule or on a site. Team leads, PR Triage, mail Mochis and your Telegram and WhatsApp chats run on your PC for now.")],
  ];
  body.append(h("h3", { class: "plan-h", text: t("Questions") }),
    ...faq.map(([q, a]) => {
      const answer = h("div", { class: "plan-a", text: a });
      const el = h("div", { class: "plan-q" },
        h("button", { class: "plan-q-head", onclick: () => el.classList.toggle("open") }, h("span", { text: q }), icon("chevron")),
        answer);
      return el;
    }));
}
