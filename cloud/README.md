# Coucou Cloud

A Cloudflare Worker that runs the Mochis while the Mac is off. A pull request
arrives on GitHub, the PR Reviewer Mochi reviews it in a sandbox on Claude
Managed Agents, and the review waits in Coucou until you click to post it.

**V0: your own Anthropic API key.** Each session runs on the subscriber's own
key, so Anthropic bills them directly. Coucou never pays for or resells Claude
usage. See "Conditions d'Anthropic" in the Cloud spec.

## How a run goes

1. GitHub sends `pull_request` to `POST /github/webhook` (signed with the app's secret).
2. Each enabled Cloud Mochi with `trigger: pr-opened` on that repo starts a
   session, once per PR head commit:
   - an agent and an environment are made once in the user's Anthropic
     organization;
   - the session gets the repo cloned on the PR's commit, the prompt with the
     PR's diff, and a spend ceiling.
3. Every minute, the cron collects the finished sessions: cost, model calls,
   the final report. A review becomes a proposal, `waiting`. A session still
   running after 30 minutes is stopped.
4. `POST /v1/runs/:id/apply` (your click in Coucou) posts the review as a
   comment, as the Coucou Cloud app. Nothing is posted without it.

## What it keeps (D1)

- Your GitHub id and login.
- The hash of the token your Mac uses.
- Your Anthropic key, sealed with AES-GCM using a Worker secret.
- Your Cloud Mochis.
- Each run's result.

It never keeps your code: the repository is cloned inside Anthropic's sandbox,
not here. It keeps no logs (`observability` off).

## Deploy (once)

1. **GitHub App**: github.com → Settings → Developer settings → GitHub Apps → New.
   - Name: "Coucou Cloud". Homepage: the repo URL.
   - Webhook URL: `https://coucou-cloud.<you>.workers.dev/github/webhook`.
     Webhook secret: a long random string (keep it for step 3).
   - Permissions:
     - Repository → Pull requests: Read and write;
     - Contents: Read-only;
     - Metadata: Read-only.
   - Events: Pull request.
   - Enable Device Flow, so the Mac can sign in.
   - Create it, note the **App ID** and the **Client ID**.
   - Make a private key: the app's **Credentials** tab → **Key pairs** → **New key**
     (a `.pem` download).
2. The key goes to Cloudflare in PKCS#8, which WebCrypto reads, without an
   intermediate file. Run this once the Worker exists (step 4 creates it):
   ```
   f=$(ls -t ~/Downloads/*.pem | head -1); [ -n "$f" ] && openssl pkcs8 -topk8 -nocrypt -in "$f" | npx wrangler secret put GITHUB_APP_PRIVATE_KEY && rm "$f"
   ```
3. In this folder:
   ```
   npm install
   npx wrangler login
   npx wrangler d1 create coucou-cloud        # paste the database_id into wrangler.toml
   npm run db:init
   openssl rand -base64 32 | npx wrangler secret put KEY_ENCRYPTION_KEY
   ```
   The webhook secret: make it once, send it to Cloudflare and keep it in the
   clipboard for the app's form, without printing it.
   ```
   S=$(openssl rand -hex 32); printf %s "$S" | pbcopy; printf %s "$S" | npx wrangler secret put GITHUB_WEBHOOK_SECRET; unset S
   ```
   Run it only once: a second run makes a new secret, and GitHub's no longer
   matches. To check, the app's **Advanced** tab lists the deliveries with a
   green tick when the Worker took them (a 401 means the secrets differ).
   Put the App ID in `GITHUB_APP_ID` in `wrangler.toml`.
4. Deploy: `npx wrangler deploy`. `curl https://coucou-cloud.<you>.workers.dev/` answers "Coucou Cloud".
5. Install the app on the repositories the Mochis should watch.

## API (for the Mac)

| Route | Body | Answer |
|---|---|---|
| `POST /v1/login` | `{ github_token }`, a user token from the app's device flow | `{ token, login, installations }` |
| `PUT /v1/anthropic-key` | `{ key, language }` | checked against Anthropic, then sealed |
| `PUT /v1/mochis` | `{ mochis: [{ id, name, repo: "owner/name", trigger: "pr-opened", instructions, model, budget_cents, enabled }] }` | replaces the user's Cloud Mochis |
| `GET /v1/runs?since=ISO` | | `{ runs: [...] }`, newest first, with `proposal` and `proposal_state` |
| `POST /v1/runs/:id/apply` | | `{ url }` of the posted review |
| `POST /v1/runs/:id/discard` | | |

Every `/v1/` route except `login` takes `Authorization: Bearer <token>`.

## Code

- `src/index.ts`: routes and the cron.
- `src/engine.ts`: start, collect, apply.
- `src/github.ts`: GitHub calls.
- `src/crypto.ts`: webhook signature, app JWT, sealing.

The prompt and the Managed Agents requests come from the brain
(`brain/src/prompt-core.ts`, `brain/src/cloud-core.ts`). A review is written
the same way on the Mac (`brain cloud try`) and in the Cloud.

Tests: `npm test`. They use SQLite in memory for D1 and a fake `fetch` for
GitHub and Anthropic.
