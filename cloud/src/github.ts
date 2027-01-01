/** GitHub, as the "Coucou Cloud" GitHub App: installation tokens, a PR's diff, posting a review. */
import { appJwt } from "./crypto.js";

const API = "https://api.github.com";

export class GitHubError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function github(token: string, method: string, route: string, body?: unknown, accept = "application/vnd.github+json"): Promise<Response> {
  const res = await fetch(`${API}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`, accept, "user-agent": "coucou-cloud", "x-github-api-version": "2022-11-28",
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new GitHubError(res.status, `GitHub ${method} ${route} : ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res;
}

/**
 * A token for one installation (1 hour). Without a scope it has the app's permissions (posting a
 * review); with one, only the repositories and permissions asked for.
 */
export async function installationToken(appId: string, privateKey: string, installationId: number,
  scope?: { repositories: string[]; permissions: Record<string, "read" | "write"> }): Promise<string> {
  const jwt = await appJwt(appId, privateKey);
  const r = await github(jwt, "POST", `/app/installations/${installationId}/access_tokens`, scope);
  return ((await r.json()) as { token: string }).token;
}

/** Who a GitHub user token belongs to (the Mac signs in with the app's device flow). */
export async function githubUser(userToken: string): Promise<{ id: number; login: string }> {
  const r = await github(userToken, "GET", "/user");
  const u = (await r.json()) as { id: number; login: string };
  return { id: u.id, login: u.login };
}

/** The files a PR touches (up to 300) and its unified diff. */
export async function prChanges(token: string, repo: string, pr: number): Promise<{ files: string[]; diff: string }> {
  const files: string[] = [];
  for (let page = 1; page <= 3; page++) {
    const r = await github(token, "GET", `/repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`);
    const batch = (await r.json()) as { filename: string }[];
    files.push(...batch.map(f => f.filename));
    if (batch.length < 100) break;
  }
  const d = await github(token, "GET", `/repos/${repo}/pulls/${pr}`, undefined, "application/vnd.github.diff");
  return { files, diff: await d.text() };
}

/** Post a review as a comment (never an approval or a request for changes). */
export async function postReview(token: string, repo: string, pr: number, body: string): Promise<string> {
  const r = await github(token, "POST", `/repos/${repo}/pulls/${pr}/reviews`, { body, event: "COMMENT" });
  return ((await r.json()) as { html_url: string }).html_url;
}

/** The installations of the Coucou Cloud app this user can see (with the app's user token). */
export async function userInstallations(userToken: string): Promise<{ id: number; account: string }[]> {
  const r = await github(userToken, "GET", "/user/installations?per_page=100");
  const j = (await r.json()) as { installations: { id: number; account: { login: string } }[] };
  return (j.installations ?? []).map(i => ({ id: i.id, account: i.account.login }));
}

/** A repository's visibility and default branch. */
export async function repoInfo(token: string, repo: string): Promise<{ private: boolean; defaultBranch: string }> {
  const r = (await (await github(token, "GET", `/repos/${repo}`)).json()) as { private: boolean; default_branch: string };
  return { private: !!r.private, defaultBranch: r.default_branch || "main" };
}

/** The commit a branch points to. */
export async function branchSha(token: string, repo: string, branch: string): Promise<string> {
  const r = (await (await github(token, "GET", `/repos/${repo}/commits/${encodeURIComponent(branch)}`)).json()) as { sha: string };
  return r.sha;
}

export interface IssueItem { number: number; title: string; body: string; url: string }

/** The open issues carrying a label, oldest first (pull requests left out). */
export async function labelledIssues(token: string, repo: string, label: string): Promise<IssueItem[]> {
  const r = await github(token, "GET", `/repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}&sort=created&direction=asc&per_page=30`);
  const list = (await r.json()) as { number: number; title: string; body: string | null; html_url: string; pull_request?: unknown }[];
  return list.filter(i => !i.pull_request).map(i => ({ number: i.number, title: i.title, body: i.body ?? "", url: i.html_url }));
}

/** The end of the failed jobs' logs of a workflow run (what CI Fixer reads). */
export async function failedLog(token: string, repo: string, runId: number, max = 14_000): Promise<string> {
  const jobs = (await (await github(token, "GET", `/repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=50`)).json()) as
    { jobs: { id: number; name: string; conclusion: string | null }[] };
  const failed = (jobs.jobs ?? []).filter(j => j.conclusion === "failure").slice(0, 3);
  const parts: string[] = [];
  for (const j of failed) {
    try {
      const log = await (await github(token, "GET", `/repos/${repo}/actions/jobs/${j.id}/logs`, undefined, "application/vnd.github.v3.raw")).text();
      parts.push(`### ${j.name}\n${log.slice(-Math.floor(max / Math.max(failed.length, 1)))}`);
    } catch { parts.push(`### ${j.name}\n(journal indisponible)`); }
  }
  return parts.join("\n\n") || "(journal indisponible)";
}

/** The commits of the last days on the default branch, one line each (what Ship Log writes from). */
export async function commitsSince(token: string, repo: string, since: Date): Promise<string> {
  const r = await github(token, "GET", `/repos/${repo}/commits?since=${since.toISOString()}&per_page=100`);
  const list = (await r.json()) as { sha: string; commit: { message: string; author?: { date?: string } } }[];
  const lines = list.filter(c => !/^Merge /.test(c.commit.message))
    .map(c => `- ${c.commit.message.split("\n")[0]} (${c.sha.slice(0, 7)}, ${(c.commit.author?.date ?? "").slice(0, 10)})`);
  return lines.length ? lines.join("\n") : "- aucun";
}

/** Post a comment on an issue (Issue Triage's reply). */
export async function postIssueComment(token: string, repo: string, issue: number, body: string): Promise<string> {
  const r = await github(token, "POST", `/repos/${repo}/issues/${issue}/comments`, { body });
  return ((await r.json()) as { html_url: string }).html_url;
}

/**
 * Open a draft PR from a Mochi's changes, made with GitHub's API: blobs, a tree on the commit it
 * started from, a commit, a new branch, the PR. Nothing touches the default branch.
 */
export async function openChangesPr(token: string, repo: string, input: {
  baseSha: string; baseRef: string; branch: string; title: string; body: string; message: string;
  files: Record<string, { mode: string; b64: string } | null>;
}): Promise<string> {
  const tree: { path: string; mode: string; type: "blob"; sha: string | null }[] = [];
  for (const [path, f] of Object.entries(input.files)) {
    if (!f) { tree.push({ path, mode: "100644", type: "blob", sha: null }); continue; }
    const b = (await (await github(token, "POST", `/repos/${repo}/git/blobs`, { content: f.b64, encoding: "base64" })).json()) as { sha: string };
    tree.push({ path, mode: f.mode, type: "blob", sha: b.sha });
  }
  const base = (await (await github(token, "GET", `/repos/${repo}/git/commits/${input.baseSha}`)).json()) as { tree: { sha: string } };
  const t = (await (await github(token, "POST", `/repos/${repo}/git/trees`, { base_tree: base.tree.sha, tree })).json()) as { sha: string };
  const c = (await (await github(token, "POST", `/repos/${repo}/git/commits`, { message: input.message, tree: t.sha, parents: [input.baseSha] })).json()) as { sha: string };
  await github(token, "POST", `/repos/${repo}/git/refs`, { ref: `refs/heads/${input.branch}`, sha: c.sha });
  const pr = { title: input.title, head: input.branch, base: input.baseRef, body: input.body };
  try {
    return ((await (await github(token, "POST", `/repos/${repo}/pulls`, { ...pr, draft: true })).json()) as { html_url: string }).html_url;
  } catch (e) {
    // draft PRs aren't available on every plan: an ordinary PR then
    if (!(e instanceof GitHubError) || e.status !== 422 || !/draft/i.test(e.message)) throw e;
    return ((await (await github(token, "POST", `/repos/${repo}/pulls`, pr)).json()) as { html_url: string }).html_url;
  }
}
