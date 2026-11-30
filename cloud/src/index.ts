/**
 * Coucou Cloud: runs the Mochis while the Mac is off, on Claude Managed Agents, with each user's
 * own Anthropic API key (V0). See README.md.
 *
 *   POST /github/webhook            GitHub App deliveries (signed)
 *   POST /v1/login                  a GitHub user token from the Mac → a Coucou token
 *   GET  /v1/me                     who you are: login, key set or not, installations, Cloud Mochis
 *   PUT  /v1/anthropic-key          the user's Anthropic key, checked then sealed
 *   PUT  /v1/mochis                 the Mochis the user turned on in the Cloud
 *   GET  /v1/runs?since=ISO         the runs and their proposals
 *   POST /v1/runs/:id/apply         post the review (the click)
 *   POST /v1/runs/:id/discard       drop it
 *   GET  /v1/plans                  the offers (public)
 *   POST /v1/billing/checkout       Stripe Checkout for an offer → { url }
 *   POST /v1/billing/portal         Stripe's customer portal → { url }
 *   POST /stripe/webhook            Stripe events (signed): the subscription's state
 *   GET  /billing/done|cancel       where Stripe sends the browser back
 *
 * What it keeps: the user's GitHub id and login, the hash of their Coucou token, their Anthropic key
 * sealed with a Worker secret, their Cloud Mochis, and each run's result. Never their code: the
 * repository is cloned inside Anthropic's sandbox, not here.
 */
import { newToken, seal, sha256, verifyGitHubSignature } from "./crypto.js";
import { applyRun, collectRuns, ensureSchema, mochisForPullRequest, startPullRequestRun, type Env, type PullRequestEvent, type UserRow } from "./engine.js";
import { githubUser, userInstallations } from "./github.js";
import { billingPage, checkoutUrl, entitled, planOf, PLANS, portalUrl, stripeEvent, verifyStripeSignature, type BillingRow } from "./billing.js";

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const now = () => new Date().toISOString();

async function authed(env: Env, req: Request): Promise<(UserRow & BillingRow) | null> {
  const token = /^Bearer\s+([0-9a-f]{64})$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  return env.DB.prepare("SELECT * FROM users WHERE token_hash = ?").bind(await sha256(token)).first<UserRow & BillingRow>();
}

async function webhook(env: Env, req: Request, ctx: ExecutionContext): Promise<Response> {
  const body = await req.text();
  if (!(await verifyGitHubSignature(env.GITHUB_WEBHOOK_SECRET, body, req.headers.get("x-hub-signature-256")))) {
    return json({ error: "bad signature" }, 401);
  }
  const event = req.headers.get("x-github-event");
  const payload = JSON.parse(body);

  if (event === "installation") {
    const inst = payload.installation as { id: number; account: { login: string } };
    if (payload.action === "deleted") {
      await env.DB.prepare("DELETE FROM installations WHERE id = ?").bind(inst.id).run();
    } else {
      const user = await env.DB.prepare("SELECT id FROM users WHERE github_id = ?").bind(payload.sender.id).first<{ id: number }>();
      if (user) await env.DB.prepare("INSERT OR REPLACE INTO installations (id, user_id, account) VALUES (?, ?, ?)").bind(inst.id, user.id, inst.account.login).run();
    }
    return json({ ok: true });
  }

  if (event === "pull_request") {
    const ev = payload as PullRequestEvent;
    const targets = await mochisForPullRequest(env, ev);
    // GitHub wants an answer within 10 seconds: the runs start after it.
    ctx.waitUntil(Promise.all(targets.map(t => startPullRequestRun(env, t.user, t.mochi, ev))));
    return json({ ok: true, runs: targets.length });
  }

  return json({ ok: true, ignored: event });
}

async function api(env: Env, req: Request, url: URL): Promise<Response> {
  if (req.method === "POST" && url.pathname === "/v1/login") {
    const { github_token } = (await req.json()) as { github_token?: string };
    if (!github_token) return json({ error: "github_token missing" }, 400);
    const gh = await githubUser(github_token);
    const token = newToken();
    await env.DB.prepare(
      `INSERT INTO users (github_id, login, token_hash, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (github_id) DO UPDATE SET login = excluded.login, token_hash = excluded.token_hash`,
    ).bind(gh.id, gh.login, await sha256(token), now()).run();
    // Installed before signing in: the installations are found from the user's side too.
    const user = await env.DB.prepare("SELECT id FROM users WHERE github_id = ?").bind(gh.id).first<{ id: number }>();
    const installs = await userInstallations(github_token).catch(() => []);
    for (const i of installs) {
      await env.DB.prepare("INSERT OR REPLACE INTO installations (id, user_id, account) VALUES (?, ?, ?)").bind(i.id, user!.id, i.account).run();
    }
    return json({ token, login: gh.login, installations: installs.map(i => i.account) });
  }

  const user = await authed(env, req);
  if (!user) return json({ error: "sign in from Coucou first" }, 401);

  if (req.method === "GET" && url.pathname === "/v1/me") {
    const inst = await env.DB.prepare("SELECT account FROM installations WHERE user_id = ?").bind(user.id).all<{ account: string }>();
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM mochis WHERE user_id = ?").bind(user.id).first<{ n: number }>();
    return json({ login: user.login, has_key: !!user.anthropic_key, installations: (inst.results ?? []).map(i => i.account), mochis: n?.n ?? 0, ...planOf(env, user) });
  }

  if (req.method === "POST" && (url.pathname === "/v1/billing/checkout" || url.pathname === "/v1/billing/portal")) {
    if (!env.STRIPE_SECRET_KEY) return json({ error: "billing isn't set up on this Cloud" }, 501);
    const { plan } = (await req.json().catch(() => ({}))) as { plan?: string };
    try {
      return json({ url: url.pathname.endsWith("checkout") ? await checkoutUrl(env, user, url.origin, plan ?? "byok") : await portalUrl(env, user, url.origin) });
    } catch (e) {
      return json({ error: (e as Error).message }, 400);
    }
  }

  if (req.method === "PUT" && url.pathname === "/v1/anthropic-key") {
    const { key, language } = (await req.json()) as { key?: string; language?: string };
    if (!key?.startsWith("sk-ant-")) return json({ error: "not an Anthropic API key" }, 400);
    const check = await fetch(`${env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com"}/v1/models?limit=1`, {
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
    });
    if (!check.ok) return json({ error: `Anthropic refused this key (${check.status})` }, 400);
    await env.DB.prepare("UPDATE users SET anthropic_key = ?, language = COALESCE(?, language) WHERE id = ?")
      .bind(await seal(env.KEY_ENCRYPTION_KEY, key), language ?? null, user.id).run();
    return json({ ok: true });
  }

  if (req.method === "PUT" && url.pathname === "/v1/mochis") {
    const { mochis } = (await req.json()) as { mochis?: { id: string; name: string; repo: string; trigger: string; instructions: string; model: string; budget_cents?: number; enabled: boolean; autonomous?: boolean }[] };
    if (!Array.isArray(mochis)) return json({ error: "mochis missing" }, 400);
    // bringing them all back to the Mac is always allowed; sending some needs an offer with the Cloud
    if (mochis.length && !entitled(env, user)) return json({ error: "subscription", plan: planOf(env, user) }, 402);
    // Only repositories whose owner has the app installed by this user.
    const owners = new Set(((await env.DB.prepare("SELECT account FROM installations WHERE user_id = ?").bind(user.id).all<{ account: string }>()).results ?? [])
      .map(r => r.account.toLowerCase()));
    const ok = mochis.filter(m => /^[\w.-]+\/[\w.-]+$/.test(m.repo) && m.id && m.instructions && owners.has(m.repo.split("/")[0]!.toLowerCase()));
    const refused = mochis.filter(m => !ok.includes(m)).map(m => m.repo);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM mochis WHERE user_id = ?").bind(user.id),
      ...ok.map(m => env.DB.prepare(
        "INSERT INTO mochis (user_id, id, name, repo, trigger, instructions, model, budget_cents, enabled, autonomous) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(user.id, m.id, m.name, m.repo, m.trigger, m.instructions, m.model, Math.min(Math.max(m.budget_cents ?? 100, 10), 500), m.enabled ? 1 : 0, m.autonomous ? 1 : 0)),
    ]);
    return json({ ok: true, mochis: ok.length, refused });
  }

  if (req.method === "GET" && url.pathname === "/v1/runs") {
    const since = url.searchParams.get("since") ?? "1970-01-01T00:00:00.000Z";
    const rows = await env.DB.prepare(
      `SELECT id, mochi_id, repo, item_type, item_number, item_title, status, started_at, finished_at, cost_usd, turns, active_seconds,
              text, proposal, proposal_state, proposal_url, error, auto
       FROM runs WHERE user_id = ? AND (started_at > ? OR finished_at > ?) ORDER BY started_at DESC LIMIT 100`,
    ).bind(user.id, since, since).all();
    return json({ runs: rows.results ?? [] });
  }

  const m = /^\/v1\/runs\/([\w-]+)\/(apply|discard)$/.exec(url.pathname);
  if (req.method === "POST" && m) {
    if (m[2] === "discard") {
      await env.DB.prepare("UPDATE runs SET proposal_state = 'discarded' WHERE id = ? AND user_id = ? AND proposal_state = 'waiting'").bind(m[1], user.id).run();
      return json({ ok: true });
    }
    try {
      return json(await applyRun(env, user.id, m[1]!));
    } catch (e) {
      return json({ error: (e as Error).message }, 409);
    }
  }

  return json({ error: "not found" }, 404);
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    try {
      await ensureSchema(env);
      if (req.method === "GET" && url.pathname === "/") return new Response("Coucou Cloud");
      if (req.method === "POST" && url.pathname === "/github/webhook") return await webhook(env, req, ctx);
      if (req.method === "POST" && url.pathname === "/stripe/webhook") {
        const body = await req.text();
        if (!(await verifyStripeSignature(env.STRIPE_WEBHOOK_SECRET ?? "", body, req.headers.get("stripe-signature")))) return json({ error: "bad signature" }, 400);
        return json({ ok: true, did: await stripeEvent(env, JSON.parse(body)) });
      }
      if (req.method === "GET" && (url.pathname === "/billing/done" || url.pathname === "/billing/cancel")) return billingPage(url.pathname.endsWith("done"));
      if (req.method === "GET" && url.pathname === "/v1/plans") return json({ plans: PLANS.map(({ lookup: _l, ...p }) => ({ ...p, currency: "eur" })) });
      if (url.pathname.startsWith("/v1/")) return await api(env, req, url);
      return json({ error: "not found" }, 404);
    } catch (e) {
      return json({ error: (e as Error).message.slice(0, 300) }, 500);
    }
  },
  async scheduled(_ev: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(ensureSchema(env).then(() => collectRuns(env)));
  },
} satisfies ExportedHandler<Env>;
