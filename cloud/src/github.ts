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
