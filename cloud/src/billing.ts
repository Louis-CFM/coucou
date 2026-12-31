/**
 * Coucou Cloud's offers and Stripe.
 *
 * Stripe direct (Checkout + Billing). While Coucou is under the French VAT franchise, no VAT is
 * charged and each invoice says so (INVOICE_FOOTER); STRIPE_TAX = "1" turns on Stripe Tax for the
 * day it is needed. The card never touches Coucou: Checkout and the customer portal open in the
 * browser, and Stripe tells the Worker what happened through its signed webhook.
 *
 * The offers live here, in one place: the app shows what /v1/plans says, so a price changes without
 * an app update. Each paid offer's Stripe price is found by its lookup key (scripts/stripe-setup.mjs
 * creates it).
 */
import type { Env, UserRow } from "./engine.js";

export interface Plan {
  id: "free" | "byok" | "solo" | "pro" | "max";
  /** Monthly price in cents, VAT included (none under the franchise); 0 for free */
  monthly: number;
  /** Yearly price in cents, when there is one */
  yearly?: number;
  /** AI credits included each month, in cents; null when the AI is on the user's own key */
  credits: number | null;
  /** How many Mochis can run in the Cloud */
  mochis: number;
  /** Can be subscribed to today (the credit offers wait for Anthropic's written answer) */
  available: boolean;
  /** Stripe price lookup key, for an offer that can be bought */
  lookup?: string;
}

export const PLANS: Plan[] = [
  { id: "free", monthly: 0, credits: null, mochis: 0, available: true },
  { id: "byok", monthly: 900, credits: null, mochis: 9, available: true, lookup: "coucou_cloud_byok_monthly" },
  { id: "solo", monthly: 1200, credits: 500, mochis: 3, available: false },
  { id: "pro", monthly: 2900, yearly: 29000, credits: 1400, mochis: 9, available: false },
  { id: "max", monthly: 9900, yearly: 99000, credits: 5700, mochis: 9, available: false },
];

export interface BillingRow {
  stripe_customer_id: string | null;
  plan: string | null;
  plan_status: string | null;
  plan_renews_at: string | null;
  plan_cancels: number | null;
}

const billingOn = (env: Env) => !!env.STRIPE_SECRET_KEY;
const comp = (env: Env, login: string) =>
  (env.COMP_LOGINS ?? "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean).includes(login.toLowerCase());

/** May this user's Mochis run in the Cloud? Yes while billing isn't set up (development), for the
 *  logins Coucou offers it to, and for an active subscription (past_due too: Stripe is retrying). */
export function entitled(env: Env, user: UserRow & Partial<BillingRow>): boolean {
  if (!billingOn(env) || comp(env, user.login)) return true;
  return ["active", "trialing", "past_due"].includes(user.plan_status ?? "");
}

/** What /v1/me says about the user's offer. */
export function planOf(env: Env, user: UserRow & Partial<BillingRow>) {
  return {
    plan: comp(env, user.login) ? "comp" : user.plan ?? "free",
    status: user.plan_status ?? null,
    renews_at: user.plan_renews_at ?? null,
    cancels: !!user.plan_cancels,
    entitled: entitled(env, user),
    billing: billingOn(env),
  };
}

// ---- Stripe's API: form-encoded, nested keys as a[b][c] ----

function form(params: Record<string, unknown>, prefix = "", out = new URLSearchParams()): URLSearchParams {
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => typeof item === "object" ? form(item as Record<string, unknown>, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(item)));
    else if (typeof v === "object") form(v as Record<string, unknown>, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export async function stripe<T = any>(env: Env, method: "GET" | "POST", path: string, params: Record<string, unknown> = {}): Promise<T> {
  const body = form(params);
  const url = `https://api.stripe.com${path}${method === "GET" && [...body].length ? `?${body}` : ""}`;
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "content-type": "application/x-www-form-urlencoded" },
    ...(method === "POST" ? { body: body.toString() } : {}),
  });
  const data = (await res.json()) as any;
  if (!res.ok) throw new Error(`Stripe: ${data?.error?.message ?? res.status}`);
  return data as T;
}

async function priceId(env: Env, lookup: string): Promise<string> {
  const list = await stripe<{ data: { id: string }[] }>(env, "GET", "/v1/prices", { lookup_keys: [lookup], active: true });
  const id = list.data[0]?.id;
  if (!id) throw new Error(`no Stripe price "${lookup}": run cloud/scripts/stripe-setup.mjs`);
  return id;
}

async function customerFor(env: Env, user: UserRow & Partial<BillingRow>): Promise<string> {
  if (user.stripe_customer_id) return user.stripe_customer_id;
  const c = await stripe<{ id: string }>(env, "POST", "/v1/customers", {
    description: `GitHub @${user.login}`,
    metadata: { user_id: user.id, github_login: user.login },
    ...(env.INVOICE_FOOTER ? { invoice_settings: { footer: env.INVOICE_FOOTER } } : {}),
  });
  await env.DB.prepare("UPDATE users SET stripe_customer_id = ? WHERE id = ?").bind(c.id, user.id).run();
  return c.id;
}

/** Said above the button that pays: French and European law want the obligation to pay, the renewal, the terms
 *  and the right to change one's mind known before the order. In both languages: Stripe shows one text to all. */
export const CHECKOUT_NOTICE =
  "By subscribing, you place an order with an obligation to pay, renewed every month until you cancel, and you accept the [terms of sale](https://louisraille.fr/coucou-cloud/terms). " +
  "The use of your Anthropic key is billed separately by Anthropic. You have 14 days to change your mind, refunded in full.\n\n" +
  "En vous abonnant, vous passez une commande avec obligation de paiement, renouvelée chaque mois jusqu'à résiliation, et vous acceptez les [conditions de vente](https://louisraille.fr/coucou-cloud/conditions). " +
  "L'utilisation de votre clé Anthropic est facturée à part par Anthropic. Vous avez 14 jours pour changer d'avis, avec remboursement total.";

/** The Checkout page for an offer, opened in the browser by the app. */
export async function checkoutUrl(env: Env, user: UserRow & Partial<BillingRow>, origin: string, planId: string): Promise<string> {
  const plan = PLANS.find(p => p.id === planId);
  if (!plan?.available || !plan.lookup) throw new Error("this offer can't be subscribed to yet");
  const tax = env.STRIPE_TAX === "1";
  const s = await stripe<{ url: string }>(env, "POST", "/v1/checkout/sessions", {
    mode: "subscription",
    customer: await customerFor(env, user),
    client_reference_id: String(user.id),
    line_items: [{ price: await priceId(env, plan.lookup), quantity: 1 }],
    subscription_data: { metadata: { plan: plan.id, user_id: user.id } },
    // louisraille.fr sends the confirmation of the contract for the sessions marked this way
    metadata: { coucou: "cloud", plan: plan.id },
    custom_text: { submit: { message: CHECKOUT_NOTICE } },
    allow_promotion_codes: true,
    billing_address_collection: "auto",
    automatic_tax: { enabled: tax },
    ...(tax ? { customer_update: { address: "auto", name: "auto" } } : {}),
    success_url: `${origin}/billing/done`,
    cancel_url: `${origin}/billing/cancel`,
  });
  return s.url;
}

/** Stripe's customer portal: change the card, see the invoices, cancel. */
export async function portalUrl(env: Env, user: UserRow & Partial<BillingRow>, origin: string): Promise<string> {
  if (!user.stripe_customer_id) throw new Error("no subscription yet");
  // the portal scripts/stripe-setup.mjs made (card, invoices, cancel at the end of the period)
  const configs = await stripe<{ data: { id: string; active: boolean; metadata?: Record<string, string> }[] }>(env, "GET", "/v1/billing_portal/configurations", { limit: 100 });
  const configuration = configs.data.find(c => c.active && c.metadata?.coucou === "cloud")?.id;
  const s = await stripe<{ url: string }>(env, "POST", "/v1/billing_portal/sessions", {
    customer: user.stripe_customer_id,
    ...(configuration ? { configuration } : {}),
    return_url: `${origin}/billing/done`,
  });
  return s.url;
}

// ---- The webhook ----

const enc = new TextEncoder();

/** Stripe-Signature: t=<seconds>,v1=<hex hmac of "t.body">[,v1=…]. Five minutes of tolerance. */
export async function verifyStripeSignature(secret: string, body: string, header: string | null, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!header || !secret) return false;
  const parts = header.split(",").map(p => p.split("=") as [string, string]);
  const t = parts.find(([k]) => k === "t")?.[1];
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !sigs.length || Math.abs(nowSec - Number(t)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${body}`)))].map(b => b.toString(16).padStart(2, "0")).join("");
  return sigs.some(s => s.length === mac.length && [...s].reduce((d, c, i) => d | (c.charCodeAt(0) ^ mac.charCodeAt(i)), 0) === 0);
}

interface StripeSubscription {
  id: string; customer: string; status: string; cancel_at_period_end?: boolean;
  current_period_end?: number;
  metadata?: { plan?: string };
  items?: { data: { current_period_end?: number; price?: { lookup_key?: string | null } }[] };
}

async function saveSubscription(env: Env, sub: StripeSubscription): Promise<void> {
  const item = sub.items?.data[0];
  const plan = sub.metadata?.plan ?? PLANS.find(p => p.lookup && p.lookup === item?.price?.lookup_key)?.id ?? "byok";
  const end = item?.current_period_end ?? sub.current_period_end;
  const ended = ["canceled", "incomplete_expired"].includes(sub.status);
  await env.DB.prepare("UPDATE users SET plan = ?, plan_status = ?, plan_renews_at = ?, plan_cancels = ? WHERE stripe_customer_id = ?")
    .bind(ended ? "free" : plan, sub.status, end ? new Date(end * 1000).toISOString() : null, sub.cancel_at_period_end ? 1 : 0, sub.customer)
    .run();
}

/** One Stripe event. Only what concerns the subscription's state; everything else is ignored. */
export async function stripeEvent(env: Env, event: { type: string; data: { object: any } }): Promise<string> {
  const o = event.data.object;
  switch (event.type) {
    case "checkout.session.completed": {
      if (o.mode !== "subscription" || !o.subscription) return "ignored";
      // the customer was made for this user; client_reference_id ties it back if it came from elsewhere
      if (o.client_reference_id) {
        await env.DB.prepare("UPDATE users SET stripe_customer_id = COALESCE(stripe_customer_id, ?) WHERE id = ?").bind(o.customer, Number(o.client_reference_id)).run();
      }
      await saveSubscription(env, await stripe<StripeSubscription>(env, "GET", `/v1/subscriptions/${o.subscription}`));
      return "subscribed";
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      await saveSubscription(env, o as StripeSubscription);
      return event.type.split(".").pop()!;
    case "invoice.payment_failed": {
      const id = typeof o.subscription === "string" ? o.subscription : o.parent?.subscription_details?.subscription;
      if (id) await saveSubscription(env, await stripe<StripeSubscription>(env, "GET", `/v1/subscriptions/${id}`));
      return "payment_failed";
    }
    default:
      return "ignored";
  }
}

/** The page Stripe sends the browser back to. Coucou's look, and nothing else to do. */
export function billingPage(done: boolean): Response {
  const title = done ? "C'est bon · You're all set" : "Rien n'a changé · Nothing changed";
  const line = done ? "Tu peux retourner dans Coucou. · You can go back to Coucou." : "Tu peux fermer cette page. · You can close this page.";
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Coucou Cloud</title><style>
html,body{height:100%;margin:0;background:#0b0b10;color:#f1f2f4;font:16px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text",Inter,sans-serif}
main{height:100%;display:grid;place-items:center;text-align:center}
.m{width:72px;height:56px;margin:0 auto 22px;border-radius:24px;background:#60a5fa;position:relative}
.m::before,.m::after{content:"";position:absolute;top:20px;width:10px;height:14px;border-radius:6px;background:#0b0b10}
.m::before{left:20px}.m::after{right:20px}
h1{font-size:22px;margin:0 0 6px}p{margin:0;color:#9aa0aa}
</style></head><body><main><div><div class="m"></div><h1>${title}</h1><p>${line}</p></div></main></body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}
