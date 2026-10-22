// Integration pollers — the Rust side of StripePoller / GithubPoller /
// VercelPoller / N8nPoller / ResendPoller / NotionPoller / CalcomPoller, plus
// Jira, which only Windows and Linux have.
//
// Same endpoints, same first-run delays and intervals as the Swift pollers. Each
// one emits an `integration` event; the island owns the badge, the sound and the
// 60 s auto-clear, exactly as the Swift handlers do.
//
// Nothing is polled until its key exists in the Credential Manager, and no
// request goes anywhere the user has not configured.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Notify;

use crate::github::{self, CiState, ContributionDay, GitHubActivity, GitHubPr, GitHubPulse, GitHubRepoCi, ReviewState};
use crate::island::WINDOW_LABEL;
use crate::jira;
use crate::log;
use crate::secrets;

const TIMEOUT: Duration = Duration::from_secs(10);

/// What the island receives. `event` is only set when something actually changed,
/// which is what drives the pill badge and the sound.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationUpdate {
    pub id: &'static str,
    pub data: Value,
    pub error: Option<String>,
    pub event: Option<IntegrationEvent>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationEvent {
    pub success: bool,
    pub label: String,
    pub detail: Option<String>,
}

pub(crate) fn emit(app: &AppHandle, update: IntegrationUpdate) {
    let _ = app.emit_to(WINDOW_LABEL, "integration", update);
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        .build()
        .unwrap_or_default()
}

/// Set from the tray's Pause item. While it is on, nothing reaches the network:
/// pausing Coucou has to mean pausing Coucou, not just hiding the island.
pub static PAUSED: AtomicBool = AtomicBool::new(false);

pub fn set_paused(on: bool) {
    PAUSED.store(on, Ordering::Relaxed);
}

/// Spawns every poller with the macOS delays and intervals.
pub fn start(app: AppHandle) {
    spawn(app.clone(), "integration_n8n", 3, 15, poll_n8n);
    spawn(app.clone(), "integration_vercel", 5, 30, poll_vercel);
    spawn(app.clone(), "integration_stripe", 6, 30, poll_stripe);
    spawn(app.clone(), "integration_resend", 6, 60, poll_resend);
    spawn(app.clone(), "integration_github", 7, 300, poll_github);
    spawn(app.clone(), "integration_gitlab", 7, 300, poll_gitlab);
    spawn(app.clone(), "integration_gitea", 7, 300, poll_gitea);
    spawn_github_loops(app.clone());
    spawn(app.clone(), "integration_calcom", 8, 300, crate::calcom::poll);
    spawn(app.clone(), jira::ID, 8, 300, poll_jira);
    spawn(app, "integration_notion", 9, 300, poll_notion);
}

/// True when the user has this integration switched on in settings.
pub(crate) fn enabled(app: &AppHandle, id: &str) -> bool {
    app.try_state::<crate::Shared>()
        .map(|shared| {
            let settings = shared.settings.lock().unwrap();
            settings.active_integrations.iter().any(|x| x == id)
        })
        .unwrap_or(false)
}

fn spawn<F, Fut>(app: AppHandle, id: &'static str, delay_secs: u64, every_secs: u64, poll: F)
where
    F: Fn(AppHandle) -> Fut + Send + 'static,
    Fut: std::future::Future<Output = ()> + Send,
{
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(delay_secs)).await;
        let mut ticker = tokio::time::interval(Duration::from_secs(every_secs));
        loop {
            ticker.tick().await;
            // The ticker keeps its cadence; we just decline to do the work. An
            // integration the user switched off, or a paused app, must make no
            // network calls at all — CLAUDE.md allows talking only to services
            // the user configured, and a disabled one is not configured.
            if PAUSED.load(Ordering::Relaxed) || !enabled(&app, id) {
                continue;
            }
            poll(app.clone()).await;
        }
    });
}

/// One-shot refresh from the Refresh buttons in the island.
pub async fn poll_once(app: AppHandle, id: &str) {
    match id {
        "integration_stripe" => poll_stripe(app).await,
        "integration_github" => {
            wake_github_pulse();
            github_refresh_if_stale("activity");
            poll_github(app).await
        }
        "integration_gitlab" => poll_gitlab(app).await,
        "integration_gitea" => poll_gitea(app).await,
        "integration_vercel" => poll_vercel(app).await,
        "integration_n8n" => poll_n8n(app).await,
        "integration_resend" => poll_resend(app).await,
        "integration_notion" => poll_notion(app).await,
        "integration_calcom" => crate::calcom::poll(app).await,
        jira::ID => poll_jira(app).await,
        _ => {}
    }
}

// ── GitLab ───────────────────────────────────────────────────────────────────
fn gitea_api_base() -> Option<String> {
    let url = secrets::get("gitea-url")?;
    let parsed = reqwest::Url::parse(url.trim()).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return None;
    }
    Some(format!("{}/api/v1", parsed.as_str().trim_end_matches('/')))
}

async fn poll_gitea(app: AppHandle) {
    if PAUSED.load(Ordering::Relaxed) || !enabled(&app, "integration_gitea") { return; }
    let (Some(token), Some(base)) = (secrets::get("gitea-token"), gitea_api_base()) else { return };
    let Ok(http) = reqwest::Client::builder().timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::none()).build() else { return };
    let user = http.get(format!("{base}/user")).header("Authorization", format!("token {token}")).send().await;
    let Ok(response) = user else { return };
    if !response.status().is_success() {
        emit(&app, IntegrationUpdate { id: "integration_gitea", data: json!({}),
            error: Some(status_error(response.status().as_u16(), &crate::i18n::t("Token lacks the needed scope"))), event: None });
        return;
    }
    let user: Value = response.json().await.unwrap_or(json!({}));
    let repos_response = http.get(format!("{base}/user/repos?limit=100&sort=updated"))
        .header("Authorization", format!("token {token}")).send().await;
    let repos: Vec<Value> = match repos_response {
        Ok(r) if r.status().is_success() => r.json().await.unwrap_or_default(),
        _ => Vec::new(),
    };
    let stars: i64 = repos.iter().filter_map(|r| r.get("stars_count").and_then(Value::as_i64)).sum();
    let open_prs: i64 = repos.iter().filter_map(|r| r.get("open_pr_counter").and_then(Value::as_i64)).sum();
    let profile_url = user.get("html_url").and_then(Value::as_str).unwrap_or("");
    // Gitea's heatmap API is the equivalent of GitHub's contribution calendar.
    // The full year supplies the compact card and detail grid. This is optional
    // on older/self-hosted instances, so a missing one never hides the stats.
    let login = user.get("login").and_then(Value::as_str).unwrap_or("");
    let heatmap: Vec<Value> = if login.is_empty() {
        Vec::new()
    } else {
        match http.get(format!("{base}/users/{login}/heatmap"))
            .header("Authorization", format!("token {token}")).send().await {
            Ok(r) if r.status().is_success() => r.json().await.unwrap_or_default(),
            _ => Vec::new(),
        }
    };
    let activity = gitea_activity(&heatmap, now_ms());
    let my_raw = gitea_get(&http, &token, format!("{base}/repos/issues/search?state=open&type=pulls&created=true&limit=20")).await;
    let review_raw = gitea_get(&http, &token, format!("{base}/repos/issues/search?state=open&type=pulls&review_requested=true&limit=20")).await;
    let my_prs = gitea_prs(&my_raw);
    let to_review = gitea_prs(&review_raw);
    let main_ci = gitea_main_ci(&http, &token, &base, &repos).await;
    let pulse = GitHubPulse { login: login.to_string(), my_prs, to_review, main_ci, fetched_at: now_ms() };
    emit(&app, IntegrationUpdate { id: "integration_gitea", data: json!({
        "totalRepos": repos.len(), "totalStars": stars, "openPRs": open_prs,
        "profileUrl": profile_url, "pulse": pulse, "activity": activity,
    }), error: None, event: None });
}

async fn gitea_get(http: &reqwest::Client, token: &str, url: String) -> Vec<Value> {
    match http.get(url).header("Authorization", format!("token {token}")).send().await {
        Ok(r) if r.status().is_success() => r.json().await.unwrap_or_default(),
        _ => Vec::new(),
    }
}

fn gitea_prs(raw: &[Value]) -> Vec<GitHubPr> {
    raw.iter().filter_map(|pr| {
        let repo = pr.get("repository")?.get("full_name")?.as_str()?.to_string();
        let number = pr.get("number")?.as_i64()?;
        Some(GitHubPr { id: format!("{repo}#{number}"), title: pr.get("title").and_then(Value::as_str).unwrap_or("").to_string(),
            url: pr.get("html_url").and_then(Value::as_str).unwrap_or("").to_string(), repo, number,
            is_draft: pr.get("is_draft").and_then(Value::as_bool).unwrap_or(false), ci: CiState::Unknown,
            review: ReviewState::Unknown, head_sha: None })
    }).collect()
}

fn gitea_ci(state: Option<&str>) -> CiState {
    match state.map(str::to_ascii_lowercase).as_deref() {
        Some("success") => CiState::Success,
        Some("pending") => CiState::Pending,
        Some("failure") | Some("error") => CiState::Failure,
        _ => CiState::Unknown,
    }
}

pub(crate) fn gitea_workflow_ci(status: Option<&str>, conclusion: Option<&str>) -> CiState {
    let s = status.map(str::to_ascii_lowercase);
    let c = conclusion.map(str::to_ascii_lowercase);

    match (s.as_deref(), c.as_deref()) {
        (Some("completed") | Some("done"), Some("success")) => CiState::Success,
        (
            Some("completed") | Some("done"),
            Some("failure") | Some("timed_out") | Some("cancelled") | Some("action_required"),
        ) => CiState::Failure,
        (Some("completed") | Some("done"), Some("skipped") | Some("neutral")) => CiState::Success,
        (
            Some(
                "running"
                | "in_progress"
                | "queued"
                | "waiting"
                | "pending"
                | "blocked"
                | "requested",
            ),
            _,
        ) => CiState::Pending,
        _ => match (s.as_deref(), c.as_deref()) {
            (Some("success"), _) | (_, Some("success")) => CiState::Success,
            (Some("failure"), _) | (_, Some("failure")) => CiState::Failure,
            (Some("pending"), _) | (_, Some("pending")) => CiState::Pending,
            _ => CiState::Unknown,
        },
    }
}

async fn gitea_actions_ci(
    http: &reqwest::Client,
    token: &str,
    base: &str,
    repo: &str,
    branch: &str,
) -> Option<(CiState, Option<String>)> {
    let url = format!("{base}/repos/{repo}/actions/runs?branch={branch}&page=1&limit=5");
    let resp = http
        .get(url)
        .header("Authorization", format!("token {token}"))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    let runs = if let Some(arr) = body.get("workflow_runs").and_then(Value::as_array) {
        arr.as_slice()
    } else if let Some(arr) = body.as_array() {
        arr.as_slice()
    } else {
        &[]
    };

    let target = runs.iter().find(|r| {
        r.get("head_branch")
            .and_then(Value::as_str)
            .map_or(true, |b| b.eq_ignore_ascii_case(branch))
    })?;

    let status = target.get("status").and_then(Value::as_str);
    let conclusion = target.get("conclusion").and_then(Value::as_str);
    let head_sha = target
        .get("head_sha")
        .and_then(Value::as_str)
        .map(str::to_string);
    let ci = gitea_workflow_ci(status, conclusion);
    if ci != CiState::Unknown {
        Some((ci, head_sha))
    } else {
        None
    }
}

async fn gitea_main_ci(http: &reqwest::Client, token: &str, base: &str, repos: &[Value]) -> Vec<GitHubRepoCi> {
    let mut out = Vec::new();
    for repo in repos.iter().take(20) {
        let Some(name) = repo.get("full_name").and_then(Value::as_str) else { continue };
        let branch = repo.get("default_branch").and_then(Value::as_str).unwrap_or("main");
        let statuses = gitea_get(http, token, format!("{base}/repos/{name}/commits/{branch}/statuses?limit=1&sort=recentupdate")).await;
        let mut ci = gitea_ci(statuses.first().and_then(|s| s.get("state")).and_then(Value::as_str));
        let mut head_sha = None;
        if ci == CiState::Unknown {
            if let Some((action_ci, action_sha)) = gitea_actions_ci(http, token, base, name, branch).await {
                ci = action_ci;
                head_sha = action_sha;
            }
        }
        out.push(GitHubRepoCi { repo: name.to_string(), url: repo.get("html_url").and_then(Value::as_str).unwrap_or("").to_string(),
            branch: branch.to_string(), ci, head_sha });
    }
    out
}

fn gitea_activity(heatmap: &[Value], fetched_at: u64) -> GitHubActivity {
    let today = (fetched_at / 86_400_000) as i64;
    let mut start = today - 364;
    start -= i64::from(civil_day(start).3);
    let mut weeks: Vec<Vec<ContributionDay>> = Vec::new();
    for day in start..=today {
        let (y, m, d, weekday) = civil_day(day);
        if weekday == 0 || weeks.is_empty() { weeks.push(Vec::new()); }
        let count = heatmap.iter().find_map(|entry| {
            let ts = entry.get("timestamp")?.as_i64()?;
            let entry_day = if ts > 10_000_000_000 { ts / 86_400_000 } else { ts / 86_400 };
            (entry_day == day).then(|| entry.get("contributions").and_then(Value::as_i64).unwrap_or(0).max(0))
        }).unwrap_or(0);
        weeks.last_mut().unwrap().push(ContributionDay {
            date: format!("{y:04}-{m:02}-{d:02}"), count, weekday,
            level: if count == 0 { 0 } else if count == 1 { 1 } else if count < 4 { 2 } else if count < 8 { 3 } else { 4 },
        });
    }
    let total = weeks.iter().flatten().map(|d| d.count).sum(); GitHubActivity { total, weeks, fetched_at }
}

/// A Gitea address or token changed: old totals belong to the previous account
/// and must not remain on the card while the new credentials are checked.
pub fn gitea_credentials_changed(app: &AppHandle) {
    emit(app, IntegrationUpdate { id: "integration_gitea", data: json!({}), error: None, event: None });
    if !PAUSED.load(Ordering::Relaxed) && enabled(app, "integration_gitea") {
        tauri::async_runtime::spawn(poll_gitea(app.clone()));
    }
}

fn gitlab_ci(raw: Option<&str>) -> CiState {
    match raw {
        Some("success") => CiState::Success,
        Some("failed") | Some("canceled") | Some("skipped") => CiState::Failure,
        Some("running") | Some("pending") | Some("created") | Some("preparing") | Some("waiting_for_resource") => CiState::Pending,
        _ => CiState::Unknown,
    }
}

/// Gregorian date and Sunday-based weekday for a day counted from 1970-01-01.
fn civil_day(day: i64) -> (i32, u32, u32, u8) {
    let z = day + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + i64::from(m <= 2);
    (year as i32, m as u32, d as u32, (day + 4).rem_euclid(7) as u8)
}

fn gitlab_activity(events: &[Value], fetched_at: u64) -> GitHubActivity {
    let mut counts: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    for event in events {
        if let Some(date) = event.get("created_at").and_then(Value::as_str).and_then(|s| s.get(..10)) {
            *counts.entry(date.to_string()).or_default() += 1;
        }
    }
    let today = (fetched_at / 86_400_000) as i64;
    let mut start = today - 364;
    start -= i64::from(civil_day(start).3); // start the first column on Sunday
    let mut weeks: Vec<Vec<ContributionDay>> = Vec::new();
    for day in start..=today {
        let (year, month, date, weekday) = civil_day(day);
        if weekday == 0 || weeks.is_empty() { weeks.push(Vec::new()); }
        let key = format!("{year:04}-{month:02}-{date:02}");
        let count = counts.get(&key).copied().unwrap_or(0);
        let level = if count == 0 { 0 } else if count == 1 { 1 } else if count <= 3 { 2 } else if count <= 7 { 3 } else { 4 };
        weeks.last_mut().unwrap().push(ContributionDay { date: key, count, level, weekday });
    }
    let total = weeks.iter().flatten().map(|day| day.count).sum();
    GitHubActivity { total, weeks, fetched_at }
}

async fn poll_gitlab(app: AppHandle) {
    if PAUSED.load(Ordering::Relaxed) || !enabled(&app, "integration_gitlab") { return; }
    let Some(token) = secrets::get("gitlab-token") else { return };
    let instance = secrets::get("gitlab-url").unwrap_or_else(|| "https://gitlab.com".into());
    let Ok(instance) = reqwest::Url::parse(instance.trim()) else { return };
    if !matches!(instance.scheme(), "http" | "https") || instance.host_str().is_none() { return; }
    let base = instance.as_str().trim_end_matches('/').to_string();
    // PRIVATE-TOKEN must never follow an instance redirect to another server.
    let Ok(http) = reqwest::Client::builder().timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::none()).build() else { return };
    let headers = |request: reqwest::RequestBuilder| request.header("PRIVATE-TOKEN", &token);
    let user = headers(http.get(format!("{base}/api/v4/user"))).send().await;
    let Ok(user) = user else { return };
    if !user.status().is_success() {
        emit(&app, IntegrationUpdate { id: "integration_gitlab", data: json!({}), error: Some(status_error(user.status().as_u16(), &crate::i18n::t("Token lacks the needed scope"))), event: None }); return;
    }
    let user: Value = user.json().await.unwrap_or(json!({}));
    let login = user.get("username").and_then(Value::as_str).unwrap_or("GitLab").to_string();
    let profile_url = user.get("web_url").and_then(Value::as_str).map(str::to_string);

    // GitHub's overview counts repositories owned by the user, so GitLab does
    // the same. Walk the pages for accurate repository and star totals; the
    // first ten (ordered by recent activity) also drive default-branch CI.
    let mut projects = Vec::new();
    for page in 1..=10 {
        let response = headers(http.get(format!("{base}/api/v4/projects")).query(&[
            ("owned", "true"),
            ("simple", "true"),
            ("order_by", "last_activity_at"),
            ("per_page", "100"),
            ("page", &page.to_string()),
        ])).send().await;
        let batch: Vec<Value> = match response {
            Ok(r) if r.status().is_success() => r.json().await.unwrap_or_default(),
            _ => Vec::new(),
        };
        let done = batch.len() < 100;
        projects.extend(batch);
        if done { break; }
    }
    let list = |url: String| async { match headers(http.get(url)).send().await { Ok(v) if v.status().is_success() => v.json::<Vec<Value>>().await.unwrap_or_default(), _ => Vec::new() } };
    let mine = list(format!("{base}/api/v4/merge_requests?scope=created_by_me&state=opened&per_page=20")).await;
    let review = list(format!("{base}/api/v4/merge_requests?scope=reviews_for_me&state=opened&per_page=20")).await;
    let mut events = Vec::new();
    let today = (now_ms() / 86_400_000) as i64;
    let (year, month, day, _) = civil_day(today - 364);
    let after = format!("{year:04}-{month:02}-{day:02}");
    for page in 1..=10 {
        let batch = list(format!("{base}/api/v4/events?scope=all&after={after}&per_page=100&page={page}")).await;
        let done = batch.len() < 100;
        events.extend(batch);
        if done { break; }
    }
    let to_pr = |v: &Value| -> Option<GitHubPr> { let repo = v.get("references")?.get("full")?.as_str()?.split('!').next()?.to_string(); let n = v.get("iid")?.as_i64()?; Some(GitHubPr { id: format!("{repo}#{n}"), title: v.get("title")?.as_str()?.to_string(), url: v.get("web_url")?.as_str()?.to_string(), repo, number: n, is_draft: v.get("draft").and_then(Value::as_bool).unwrap_or(false), ci: gitlab_ci(v.get("head_pipeline").and_then(|p| p.get("status")).and_then(Value::as_str)), review: ReviewState::Unknown, head_sha: v.get("sha").and_then(Value::as_str).map(str::to_string) }) };
    let mut main_ci = Vec::new();
    for project in projects.iter().take(10) {
        let (Some(id), Some(repo), Some(url)) = (project.get("id").and_then(Value::as_i64), project.get("path_with_namespace").and_then(Value::as_str), project.get("web_url").and_then(Value::as_str)) else { continue };
        let branch = project.get("default_branch").and_then(Value::as_str).unwrap_or("main");
        let pipelines: Vec<Value> = match http.get(format!("{base}/api/v4/projects/{id}/pipelines")).query(&[("ref", branch), ("per_page", "1")]).header("PRIVATE-TOKEN", &token).send().await { Ok(r) if r.status().is_success() => r.json().await.unwrap_or_default(), _ => Vec::new() };
        let ci = gitlab_ci(pipelines.first().and_then(|p| p.get("status")).and_then(Value::as_str));
        main_ci.push(GitHubRepoCi { repo: repo.into(), url: url.into(), branch: branch.into(), ci, head_sha: None });
    }
    let fetched_at = now_ms();
    let pulse = GitHubPulse { login, my_prs: mine.iter().filter_map(to_pr).collect(), to_review: review.iter().filter_map(to_pr).collect(), main_ci, fetched_at };
    let activity = gitlab_activity(&events, fetched_at);
    let stars: i64 = projects.iter().filter_map(|p| p.get("star_count").and_then(Value::as_i64)).sum();
    emit(&app, IntegrationUpdate { id: "integration_gitlab", data: json!({ "projects": projects.len(), "totalRepos": projects.len(), "totalStars": stars, "profileUrl": profile_url, "pulse": pulse, "activity": activity }), error: None, event: None });
}

/// Remembers the newest id per integration so an event fires once, not on every poll.
struct Seen(Mutex<std::collections::HashMap<&'static str, String>>);

static SEEN: std::sync::LazyLock<Seen> =
    std::sync::LazyLock::new(|| Seen(Mutex::new(std::collections::HashMap::new())));

/// Returns true the first time a given id is seen (and false on the very first
/// load, which only fills the card).
fn is_new(key: &'static str, id: &str) -> bool {
    let mut map = SEEN.0.lock().unwrap();
    match map.insert(key, id.to_string()) {
        Some(previous) => previous != id,
        None => false, // first poll: populate silently, like the Swift pollers
    }
}

/// The card's error line, in the interface language (i18n.rs);
/// `unauthorised_hint` comes translated.
fn status_error(code: u16, unauthorised_hint: &str) -> String {
    match code {
        401 => crate::i18n::t("Invalid API key (401)"),
        403 => unauthorised_hint.to_string(),
        _ => crate::i18n::tf("API error {code}", &[("code", &code.to_string())]),
    }
}

// ── Stripe ────────────────────────────────────────────────────────────────────

fn parse_stripe_balance(json: &Value) -> (i64, String) {
    let mut buckets: Vec<Value> = Vec::new();
    for k in ["available", "pending"] {
        if let Some(arr) = json.get(k).and_then(Value::as_array) {
            buckets.extend(arr.iter().cloned());
        }
    }
    let currency = buckets
        .first()
        .and_then(|b| b.get("currency"))
        .and_then(Value::as_str)
        .unwrap_or("eur")
        .to_string();
    let amount: i64 = buckets
        .iter()
        .filter(|b| b.get("currency").and_then(Value::as_str) == Some(&currency))
        .filter_map(|b| b.get("amount").and_then(Value::as_i64))
        .sum();
    (amount, currency)
}

async fn poll_stripe(app: AppHandle) {
    let Some(key) = secrets::get("stripe-api-key") else { return };
    let auth = format!("Basic {}", crate::claude::base64_for(format!("{key}:").as_bytes()));
    let http = client();

    let balance = http
        .get("https://api.stripe.com/v1/balance")
        .header("Authorization", &auth)
        .send()
        .await;

    let (amount, currency) = match balance {
        Ok(r) if r.status().is_success() => {
            let json: Value = r.json().await.unwrap_or(json!({}));
            parse_stripe_balance(&json)
        }
        Ok(r) => {
            let code = r.status().as_u16();
            emit(&app, IntegrationUpdate {
                id: "integration_stripe",
                data: json!({}),
                error: Some(status_error(code, &crate::i18n::t("Use a secret key (sk_live_… not pk_live_…)"))),
                event: None,
            });
            return;
        }
        Err(e) => {
            emit(&app, IntegrationUpdate {
                id: "integration_stripe",
                data: json!({}),
                error: Some(crate::i18n::tf("No connection: {error}", &[("error", &e.to_string())])),
                event: None,
            });
            return;
        }
    };

    let charges = http
        .get("https://api.stripe.com/v1/charges?limit=3")
        .header("Authorization", &auth)
        .send()
        .await;
    let Ok(response) = charges else { return };
    if !response.status().is_success() {
        return;
    }
    let json: Value = response.json().await.unwrap_or(json!({}));
    let payments: Vec<Value> = json
        .get("data")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|c| {
                    let description = c
                        .get("description")
                        .and_then(Value::as_str)
                        .or_else(|| {
                            c.get("billing_details")
                                .and_then(|b| b.get("name"))
                                .and_then(Value::as_str)
                        })
                        .map(str::to_string);
                    Some(json!({
                        "id": c.get("id")?.as_str()?,
                        "amount": c.get("amount")?.as_i64()?,
                        "currency": c.get("currency")?.as_str()?,
                        "description": description,
                        "createdAt": c.get("created").and_then(Value::as_i64).unwrap_or(0) * 1000,
                        "status": c.get("status").and_then(Value::as_str).unwrap_or("succeeded"),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();

    let newest = payments
        .first()
        .and_then(|p| p.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let event = if !newest.is_empty() && is_new("stripe", &newest) {
        let label = payments[0]
            .get("description")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| {
                let cents = payments[0].get("amount").and_then(Value::as_i64).unwrap_or(0);
                format!("{:.2}", cents as f64 / 100.0)
            });
        Some(IntegrationEvent { success: true, label, detail: None })
    } else {
        None
    };

    emit(&app, IntegrationUpdate {
        id: "integration_stripe",
        data: json!({ "balance": amount, "currency": currency, "payments": payments }),
        error: None,
        event,
    });
}

// ── GitHub ────────────────────────────────────────────────────────────────────

async fn poll_github(app: AppHandle) {
    let Some(token) = secrets::get("github-token") else { return };
    let http = client();

    let user = http
        .get("https://api.github.com/user")
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "Coucou")
        .send()
        .await;
    let Ok(response) = user else { return };
    if !response.status().is_success() {
        emit(&app, IntegrationUpdate {
            id: "integration_github",
            data: json!({}),
            error: Some(status_error(response.status().as_u16(), &crate::i18n::t("Token lacks the needed scope"))),
            event: None,
        });
        return;
    }
    let json: Value = response.json().await.unwrap_or(json!({}));
    let public = json.get("public_repos").and_then(Value::as_i64).unwrap_or(0);
    let private = json
        .get("owned_private_repos")
        .or_else(|| json.get("total_private_repos"))
        .and_then(Value::as_i64)
        .unwrap_or(0);

    let total_repos = public + private;
    let max_pages = calculate_repo_pages(total_repos);
    let mut stars: i64 = 0;

    for page in 1..=max_pages {
        let url = format!(
            "https://api.github.com/user/repos?per_page=100&affiliation=owner&sort=pushed&page={page}"
        );
        let resp = http
            .get(&url)
            .header("Authorization", format!("Bearer {token}"))
            .header("Accept", "application/vnd.github+json")
            .header("User-Agent", "Coucou")
            .send()
            .await;
        match resp {
            Ok(r) if r.status().is_success() => {
                let Ok(list) = r.json::<Vec<Value>>().await else { break };
                let count = list.len();
                stars += sum_repo_stars(&list);
                if count < 100 {
                    break;
                }
            }
            _ => break,
        }
    }

    GITHUB.cache.lock().unwrap().stats = Some((total_repos, stars));
    emit_github(&app);
}

pub(crate) fn calculate_repo_pages(total_repos: i64) -> usize {
    if total_repos <= 0 {
        1
    } else {
        usize::try_from((total_repos + 99) / 100).unwrap_or(1).clamp(1, 50)
    }
}

pub(crate) fn sum_repo_stars(repos: &[Value]) -> i64 {
    repos
        .iter()
        .filter_map(|r| r.get("stargazers_count").and_then(Value::as_i64))
        .sum()
}

// ── GitHub pulse and activity (GithubPoller.swift) ────────────────────────────
//
// Two more loops next to the stats above, with the Mac cadence: the pulse (my
// pull requests and their CI, reviews waiting for me, default-branch CI) 10 s
// after launch, then every 60 s while some CI is running and every 5 min
// otherwise; the contribution calendar 15 s after launch, then every 30 min.
// Neither touches the network while the pill is off or Coucou is paused, and
// the island wakes them when the card is opened on stale data.
//
// All three results are kept here and always sent together, so one poll never
// wipes what another one reported.

const GITHUB_ID: &str = "integration_github";

#[derive(Default)]
struct GitHubCache {
    /// (repositories, stars)
    stats: Option<(i64, i64)>,
    pulse: Option<GitHubPulse>,
    activity: Option<GitHubActivity>,
}

struct GitHubLoops {
    cache: Mutex<GitHubCache>,
    /// Bumped when the token changes: a response for the old token is dropped.
    generation: AtomicU64,
    pulse_wake: Notify,
    activity_wake: Notify,
    pulse_busy: AtomicBool,
    activity_busy: AtomicBool,
}

static GITHUB: std::sync::LazyLock<GitHubLoops> = std::sync::LazyLock::new(|| GitHubLoops {
    cache: Mutex::new(GitHubCache::default()),
    generation: AtomicU64::new(0),
    pulse_wake: Notify::new(),
    activity_wake: Notify::new(),
    pulse_busy: AtomicBool::new(false),
    activity_busy: AtomicBool::new(false),
});

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// What the island's GitHub card receives: whichever of the three is known.
fn github_card_data(cache: &GitHubCache) -> Value {
    let mut data = serde_json::Map::new();
    if let Some((repos, stars)) = cache.stats {
        data.insert("totalRepos".into(), json!(repos));
        data.insert("totalStars".into(), json!(stars));
    }
    if let Some(pulse) = &cache.pulse {
        data.insert("pulse".into(), serde_json::to_value(pulse).unwrap_or(Value::Null));
    }
    if let Some(activity) = &cache.activity {
        data.insert("activity".into(), serde_json::to_value(activity).unwrap_or(Value::Null));
    }
    Value::Object(data)
}

fn emit_github(app: &AppHandle) {
    let data = github_card_data(&GITHUB.cache.lock().unwrap());
    emit(app, IntegrationUpdate { id: GITHUB_ID, data, error: None, event: None });
}

fn spawn_github_loops(app: AppHandle) {
    let pulse_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut wait = Duration::from_secs(10);
        loop {
            // Sleeps for `wait`, or less when the island asks for fresh data.
            let _ = tokio::time::timeout(wait, GITHUB.pulse_wake.notified()).await;
            let pending = run_github_pulse(&pulse_app).await;
            wait = Duration::from_secs(if pending { 60 } else { 300 });
        }
    });
    tauri::async_runtime::spawn(async move {
        let mut wait = Duration::from_secs(15);
        loop {
            let _ = tokio::time::timeout(wait, GITHUB.activity_wake.notified()).await;
            run_github_activity(&app).await;
            wait = Duration::from_secs(1800);
        }
    });
}

/// One authenticated GraphQL call. Partial errors are logged (as a count) and the
/// data parsed anyway; only a response without `data` is dropped.
async fn github_graphql(token: &str, query: &str, what: &str) -> Option<Value> {
    let response = client()
        .post("https://api.github.com/graphql")
        .header("Authorization", format!("Bearer {token}"))
        .header("Content-Type", "application/json")
        .header("User-Agent", "Coucou")
        .json(&json!({ "query": query }))
        .send()
        .await;
    let Ok(response) = response else {
        log::line(format!("github {what}: no connection"));
        return None;
    };
    if !response.status().is_success() {
        log::line(format!("github {what} HTTP {}", response.status().as_u16()));
        return None;
    }
    let root: Value = response.json().await.ok()?;
    let errors = github::graphql_error_count(&root);
    if errors > 0 {
        log::line(format!("github {what} GraphQL errors: {errors}"));
    }
    root.get("data").filter(|d| d.is_object())?;
    Some(root)
}

/// Returns whether some CI is still running, which sets the next interval.
async fn run_github_pulse(app: &AppHandle) -> bool {
    if PAUSED.load(Ordering::Relaxed) || !enabled(app, GITHUB_ID) {
        return false;
    }
    let Some(token) = secrets::get("github-token") else { return false };
    let generation = GITHUB.generation.load(Ordering::SeqCst);
    GITHUB.pulse_busy.store(true, Ordering::SeqCst);
    let root = github_graphql(&token, github::PULSE_QUERY, "pulse").await;
    GITHUB.pulse_busy.store(false, Ordering::SeqCst);
    let Some(pulse) = root.and_then(|r| GitHubPulse::parse(&r, now_ms())) else { return false };
    let pending = pulse.has_pending();

    let events = {
        let mut cache = GITHUB.cache.lock().unwrap();
        // The token changed while this was in flight: it answers for someone else.
        if GITHUB.generation.load(Ordering::SeqCst) != generation {
            return pending;
        }
        let events = GitHubPulse::events(cache.pulse.as_ref(), &pulse);
        cache.pulse = Some(pulse);
        events
    };
    emit_github(app);
    if !events.is_empty() {
        let _ = app.emit_to(WINDOW_LABEL, "github-alerts", &events);
    }
    pending
}

async fn run_github_activity(app: &AppHandle) {
    if PAUSED.load(Ordering::Relaxed) || !enabled(app, GITHUB_ID) {
        return;
    }
    let Some(token) = secrets::get("github-token") else { return };
    let generation = GITHUB.generation.load(Ordering::SeqCst);
    GITHUB.activity_busy.store(true, Ordering::SeqCst);
    let root = github_graphql(&token, github::ACTIVITY_QUERY, "activity").await;
    GITHUB.activity_busy.store(false, Ordering::SeqCst);
    let Some(activity) = root.and_then(|r| GitHubActivity::parse(&r, now_ms())) else { return };
    {
        let mut cache = GITHUB.cache.lock().unwrap();
        if GITHUB.generation.load(Ordering::SeqCst) != generation {
            return;
        }
        cache.activity = Some(activity);
    }
    emit_github(app);
}

fn wake_github_pulse() {
    if !GITHUB.pulse_busy.load(Ordering::SeqCst) {
        GITHUB.pulse_wake.notify_one();
    }
}

/// The card was opened: fetch now if what it shows is older than the Mac's
/// limits (1 min for the pulse, 5 min for the activity grid). No-op while a
/// request is already in flight.
pub fn github_refresh_if_stale(section: &str) {
    let now = now_ms();
    let cache = GITHUB.cache.lock().unwrap();
    match section {
        "pulse" => {
            let fetched = cache.pulse.as_ref().map(|p| p.fetched_at);
            if !GITHUB.pulse_busy.load(Ordering::SeqCst) && github::is_stale(fetched, now, 60) {
                GITHUB.pulse_wake.notify_one();
            }
        }
        "activity" => {
            let fetched = cache.activity.as_ref().map(|a| a.fetched_at);
            if !GITHUB.activity_busy.load(Ordering::SeqCst) && github::is_stale(fetched, now, 300) {
                GITHUB.activity_wake.notify_one();
            }
        }
        _ => {}
    }
}

/// The GitHub token was saved or removed: forget what the old one fetched, drop
/// its requests still in flight, and fetch again right away.
pub fn github_token_changed(app: &AppHandle) {
    GITHUB.generation.fetch_add(1, Ordering::SeqCst);
    let has_token = secrets::get("github-token").is_some();
    {
        let mut cache = GITHUB.cache.lock().unwrap();
        cache.pulse = None;
        cache.activity = None;
        if !has_token {
            cache.stats = None;
        }
    }
    emit_github(app);
    GITHUB.pulse_wake.notify_one();
    GITHUB.activity_wake.notify_one();
    if has_token && !PAUSED.load(Ordering::Relaxed) && enabled(app, GITHUB_ID) {
        tauri::async_runtime::spawn(poll_github(app.clone()));
    }
}

/// Switching the pill off forgets the pulse, so switching it back on starts
/// silent instead of alerting on everything that changed in between.
pub fn settings_saved(app: &AppHandle, active_integrations: &[String]) {
    if active_integrations.iter().any(|id| id == GITHUB_ID) {
        return;
    }
    let had_data = {
        let mut cache = GITHUB.cache.lock().unwrap();
        let had = cache.pulse.is_some() || cache.activity.is_some();
        cache.pulse = None;
        cache.activity = None;
        had
    };
    if had_data {
        emit_github(app);
    }
}

// ── Vercel ────────────────────────────────────────────────────────────────────

async fn poll_vercel(app: AppHandle) {
    let Some(token) = secrets::get("vercel-token") else { return };
    let response = client()
        .get("https://api.vercel.com/v6/deployments?limit=5")
        .header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/json")
        .send()
        .await;
    let Ok(response) = response else { return };
    if !response.status().is_success() {
        emit(&app, IntegrationUpdate {
            id: "integration_vercel",
            data: json!({}),
            error: Some(status_error(response.status().as_u16(), &crate::i18n::t("Token lacks access"))),
            event: None,
        });
        return;
    }
    let json: Value = response.json().await.unwrap_or(json!({}));
    let terminal = ["READY", "ERROR", "CANCELED"];
    let deployments: Vec<Value> = json
        .get("deployments")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|d| {
                    let state = d.get("state")?.as_str()?;
                    if !terminal.contains(&state) {
                        return None;
                    }
                    let meta = d.get("meta");
                    let pick = |keys: [&str; 3]| {
                        meta.and_then(|m| keys.iter().find_map(|k| m.get(*k).and_then(Value::as_str)))
                            .map(str::to_string)
                    };
                    Some(json!({
                        "id": d.get("uid")?.as_str()?,
                        "projectName": d.get("name")?.as_str()?,
                        "url": d.get("url").and_then(Value::as_str).unwrap_or(""),
                        "state": state,
                        "createdAt": d.get("createdAt").and_then(Value::as_f64).unwrap_or(0.0),
                        "commitMessage": pick(["githubCommitMessage", "gitlabCommitMessage", "bitbucketCommitMessage"]),
                        "branch": pick(["githubCommitRef", "gitlabCommitRef", "bitbucketBranch"]),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();

    let event = deployments.first().and_then(|latest| {
        let id = latest.get("id")?.as_str()?;
        if !is_new("vercel", id) {
            return None;
        }
        let success = latest.get("state")?.as_str()? == "READY";
        Some(IntegrationEvent {
            success,
            label: latest.get("projectName")?.as_str()?.to_string(),
            detail: None,
        })
    });

    emit(&app, IntegrationUpdate {
        id: "integration_vercel",
        data: json!({ "deployments": deployments }),
        error: None,
        event,
    });
}

// ── Resend ────────────────────────────────────────────────────────────────────

async fn poll_resend(app: AppHandle) {
    let Some(key) = secrets::get("resend-api-key") else { return };
    let response = client()
        .get("https://api.resend.com/emails?limit=100")
        .header("Authorization", format!("Bearer {key}"))
        .header("Accept", "application/json")
        .send()
        .await;
    let Ok(response) = response else { return };
    if !response.status().is_success() {
        emit(&app, IntegrationUpdate {
            id: "integration_resend",
            data: json!({}),
            error: Some(status_error(response.status().as_u16(), &crate::i18n::t("Key lacks access"))),
            event: None,
        });
        return;
    }
    let json: Value = response.json().await.unwrap_or(json!({}));
    let total = json
        .get("total")
        .or_else(|| json.get("count"))
        .and_then(Value::as_i64);
    let emails: Vec<Value> = json
        .get("data")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .take(5)
                .filter_map(|e| {
                    let to = match e.get("to") {
                        Some(Value::Array(a)) => a.clone(),
                        Some(Value::String(s)) => vec![Value::String(s.clone())],
                        _ => vec![],
                    };
                    Some(json!({
                        "id": e.get("id")?.as_str()?,
                        "to": to,
                        "subject": e.get("subject").and_then(Value::as_str).unwrap_or(""),
                        "createdAt": e.get("created_at").and_then(Value::as_str).unwrap_or(""),
                        "lastEvent": e.get("last_event").and_then(Value::as_str).unwrap_or(""),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();

    emit(&app, IntegrationUpdate {
        id: "integration_resend",
        data: json!({ "emails": emails, "total": total }),
        error: None,
        event: None,
    });
}

// ── Notion ────────────────────────────────────────────────────────────────────

async fn poll_notion(app: AppHandle) {
    let Some(token) = secrets::get("notion-api-key") else { return };
    let response = client()
        .post("https://api.notion.com/v1/search")
        .header("Authorization", format!("Bearer {token}"))
        .header("Notion-Version", "2022-06-28")
        .header("Content-Type", "application/json")
        .json(&json!({
            "sort": { "direction": "descending", "timestamp": "last_edited_time" },
            "page_size": 3
        }))
        .send()
        .await;
    let Ok(response) = response else { return };
    if !response.status().is_success() {
        emit(&app, IntegrationUpdate {
            id: "integration_notion",
            data: json!({}),
            error: Some(status_error(response.status().as_u16(), &crate::i18n::t("Integration lacks access"))),
            event: None,
        });
        return;
    }
    let json: Value = response.json().await.unwrap_or(json!({}));
    let pages: Vec<Value> = json
        .get("results")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(parse_notion_page).collect())
        .unwrap_or_default();

    emit(&app, IntegrationUpdate {
        id: "integration_notion",
        data: json!({ "pages": pages }),
        error: None,
        event: None,
    });
}

fn parse_notion_page(obj: &Value) -> Option<Value> {
    let id = obj.get("id")?.as_str()?;
    let is_database = obj.get("object").and_then(Value::as_str) == Some("database");

    let mut title = "Untitled".to_string();
    if is_database {
        if let Some(text) = obj
            .get("title")
            .and_then(Value::as_array)
            .and_then(|a| a.first())
            .and_then(|t| t.get("plain_text"))
            .and_then(Value::as_str)
        {
            if !text.is_empty() {
                title = text.to_string();
            }
        }
    } else if let Some(props) = obj.get("properties").and_then(Value::as_object) {
        for prop in props.values() {
            if prop.get("type").and_then(Value::as_str) != Some("title") {
                continue;
            }
            if let Some(text) = prop
                .get("title")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(|t| t.get("plain_text"))
                .and_then(Value::as_str)
            {
                if !text.is_empty() {
                    title = text.to_string();
                    break;
                }
            }
        }
    }

    let emoji = obj
        .get("icon")
        .filter(|i| i.get("type").and_then(Value::as_str) == Some("emoji"))
        .and_then(|i| i.get("emoji"))
        .and_then(Value::as_str);

    Some(json!({
        "id": id,
        "title": title,
        "emoji": emoji,
        "lastEditedAt": obj.get("last_edited_time").and_then(Value::as_str)?,
        "url": obj.get("url").and_then(Value::as_str).unwrap_or("https://notion.so"),
    }))
}

// ── Cal.com ───────────────────────────────────────────────────────────────────

// ── Jira ──────────────────────────────────────────────────────────────────────

async fn poll_jira(app: AppHandle) {
    if PAUSED.load(Ordering::Relaxed) || !enabled(&app, jira::ID) {
        return;
    }
    let Some(account) = jira::account() else { return };
    let Ok(http) = reqwest::Client::builder().timeout(TIMEOUT).redirect(reqwest::redirect::Policy::none()).build() else {
        return;
    };
    let Ok(response) = jira_get(&http, &account, format!("{}/rest/api/2/myself", account.base)).await else { return };
    if !response.status().is_success() {
        emit(&app, IntegrationUpdate {
            id: jira::ID,
            data: json!({}),
            error: Some(status_error(response.status().as_u16(), &crate::i18n::t("Token lacks access"))),
            event: None,
        });
        return;
    }
    let me = jira::me(&response.json().await.unwrap_or(json!({})));
    let now = now_ms() as i64;

    let followed = jira_search(&http, &account, &jira::followed_jql(), "summary,comment", 25).await;
    let since = now - jira::COMMENT_WINDOW_DAYS * 86_400_000;
    let comments = jira::recent_comments(&followed, &me, &account.base, since);
    let sprint = jira_sprint(&http, &account, &me, now).await;

    let event = comments.first().and_then(|c| {
        let id = c.get("id").and_then(Value::as_str)?;
        if !is_new("jira", id) {
            return None;
        }
        let key = c.get("key").and_then(Value::as_str).unwrap_or_default();
        let label = if c.get("mention").and_then(Value::as_bool).unwrap_or(false) {
            crate::i18n::tf("Mentioned on {key}", &[("key", key)])
        } else {
            crate::i18n::tf("New comment on {key}", &[("key", key)])
        };
        let author = c.get("author").and_then(Value::as_str).unwrap_or_default();
        let text = c.get("text").and_then(Value::as_str).unwrap_or_default();
        Some(IntegrationEvent { success: true, label, detail: Some(format!("{author}: {text}")) })
    });
    emit(&app, IntegrationUpdate {
        id: jira::ID,
        data: json!({ "me": me.display_name, "comments": comments, "sprint": sprint }),
        error: None,
        event,
    });
}

fn jira_get(http: &reqwest::Client, account: &jira::Account, url: String) -> impl std::future::Future<Output = reqwest::Result<reqwest::Response>> {
    http.get(url).header("Authorization", &account.auth).header("Accept", "application/json").send()
}

/// The issues a JQL query finds, or none when Jira refuses it.
async fn jira_search(http: &reqwest::Client, account: &jira::Account, jql: &str, fields: &str, max: u32) -> Vec<Value> {
    let url = jira::search_url(account, jql, fields, max);
    match jira_get(http, account, url).await {
        Ok(r) if r.status().is_success() => {
            let json: Value = r.json().await.unwrap_or(json!({}));
            json.get("issues").and_then(Value::as_array).cloned().unwrap_or_default()
        }
        _ => Vec::new(),
    }
}

/// The active sprint the user's latest sprint issue sits in, with its progress.
async fn jira_sprint(http: &reqwest::Client, account: &jira::Account, me: &jira::Me, now: i64) -> Option<Value> {
    let issues = jira_search(http, account, jira::SPRINT_JQL, "summary", 1).await;
    let key = issues.first()?.get("key")?.as_str()?;
    if !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return None;
    }
    let response = jira_get(http, account, format!("{}/rest/agile/1.0/issue/{key}?fields=sprint", account.base)).await.ok()?;
    let issue: Value = response.error_for_status().ok()?.json().await.ok()?;
    let sprint = issue.pointer("/fields/sprint").filter(|s| s.is_object())?.clone();
    let id = sprint.get("id")?.as_i64()?;

    let mut all: Vec<Value> = Vec::new();
    while all.len() < 500 {
        let url = format!("{}/rest/agile/1.0/sprint/{id}/issue?fields=status,assignee&maxResults=100&startAt={}", account.base, all.len());
        let page: Value = jira_get(http, account, url).await.ok()?.error_for_status().ok()?.json().await.ok()?;
        let batch = page.get("issues").and_then(Value::as_array).cloned().unwrap_or_default();
        let total = page.get("total").and_then(Value::as_u64).unwrap_or(0) as usize;
        let empty = batch.is_empty();
        all.extend(batch);
        if empty || all.len() >= total {
            break;
        }
    }
    jira::sprint_summary(&sprint, &all, me, &account.base, now)
}

/// A Jira address, email or token changed: the card restarts from the new account.
pub fn jira_credentials_changed(app: &AppHandle) {
    emit(app, IntegrationUpdate { id: jira::ID, data: json!({}), error: None, event: None });
    if !PAUSED.load(Ordering::Relaxed) && enabled(app, jira::ID) {
        tauri::async_runtime::spawn(poll_jira(app.clone()));
    }
}

// ── n8n ───────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq)]
struct N8nExecution {
    id: String,
    workflow: String,
    status: String,
    detail: Option<String>,
}

static N8N_LAST: std::sync::LazyLock<Mutex<Option<N8nExecution>>> =
    std::sync::LazyLock::new(|| Mutex::new(None));

/// An n8n URL or API key changed: forget the previously seen execution so the
/// next poll runs immediately with the new credentials.
pub fn n8n_credentials_changed(app: &AppHandle) {
    SEEN.0.lock().unwrap().remove("n8n");
    *N8N_LAST.lock().unwrap() = None;
    emit(app, IntegrationUpdate { id: "integration_n8n", data: json!({}), error: None, event: None });
    if !PAUSED.load(Ordering::Relaxed) && enabled(app, "integration_n8n") {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            poll_n8n(app).await;
        });
    }
}

fn extract_n8n_workflow_name(json: &Value) -> Option<String> {
    json.get("workflowData")
        .and_then(|w| w.get("name"))
        .and_then(Value::as_str)
        .or_else(|| json.get("workflowName").and_then(Value::as_str))
        .or_else(|| json.get("name").and_then(Value::as_str))
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

async fn poll_n8n(app: AppHandle) {
    if PAUSED.load(Ordering::Relaxed) || !enabled(&app, "integration_n8n") {
        return;
    }
    let (Some(key), Some(raw_base)) = (secrets::get("n8n-api-key"), secrets::get("n8n-url")) else {
        return;
    };
    let base = raw_base.trim_end_matches('/').to_string();
    let http = client();

    // Same two shapes as the Swift poller: the public API first, then /rest.
    let list_urls = [
        format!("{base}/api/v1/executions?limit=10&includeData=false"),
        format!("{base}/rest/executions?limit=10&includeData=false"),
    ];

    let mut items: Option<Vec<Value>> = None;
    let mut last_status: Option<u16> = None;
    let mut last_err: Option<String> = None;
    for url in &list_urls {
        let response = http.get(url).header("X-N8N-API-KEY", &key).header("Accept", "application/json").send().await;
        let response = match response {
            Ok(r) => r,
            Err(e) => {
                last_err = Some(e.to_string());
                continue;
            }
        };
        if !response.status().is_success() {
            // Only the status: a self-hosted base URL can carry credentials.
            log::line(format!("n8n list HTTP {}", response.status()));
            last_status = Some(response.status().as_u16());
            continue;
        }
        let Ok(json) = response.json::<Value>().await else { continue };
        items = match &json {
            Value::Object(o) => o.get("data").and_then(Value::as_array).cloned(),
            Value::Array(a) => Some(a.clone()),
            _ => None,
        };
        if items.is_some() {
            break;
        }
    }

    let Some(list) = items else {
        let error = match (last_status, last_err) {
            (Some(code), _) => status_error(code, &crate::i18n::t("Key lacks access")),
            (None, Some(err)) => crate::i18n::tf("No connection: {error}", &[("error", &err)]),
            (None, None) => crate::i18n::tf("API error {code}", &[("code", "?")]),
        };
        emit(&app, IntegrationUpdate { id: "integration_n8n", data: json!({}), error: Some(error), event: None });
        return;
    };

    let Some(first) = find_terminal_execution(&list) else {
        // Seed SEEN so the first future execution is not treated as the initial load.
        let _ = is_new("n8n", "");
        *N8N_LAST.lock().unwrap() = None;
        emit(&app, IntegrationUpdate { id: "integration_n8n", data: json!({}), error: None, event: None });
        return;
    };
    let Some(id) = parse_execution_id(first) else { return };

    let status = first.get("status").and_then(Value::as_str).unwrap_or("");
    let fresh = is_new("n8n", &id);
    let success = status == "success";

    let cached = {
        let guard = N8N_LAST.lock().unwrap();
        guard.as_ref().filter(|prev| prev.id == id && prev.status == status).cloned()
    };

    let (name, detail) = if let Some(prev) = cached.filter(|_| !fresh) {
        (prev.workflow, prev.detail)
    } else {
        let detail_urls = [
            format!("{base}/api/v1/executions/{id}?includeData=true"),
            format!("{base}/api/v1/executions/{id}"),
            format!("{base}/rest/executions/{id}?includeData=true"),
            format!("{base}/rest/executions/{id}"),
        ];
        let mut name = extract_n8n_workflow_name(first).unwrap_or_else(|| crate::i18n::t("Workflow"));
        let mut detail = None;
        for url in &detail_urls {
            let Ok(response) = http.get(url).header("X-N8N-API-KEY", &key).header("Accept", "application/json").send().await
            else {
                continue;
            };
            if !response.status().is_success() {
                continue;
            }
            let Ok(json) = response.json::<Value>().await else { continue };
            name = extract_n8n_workflow_name(&json).unwrap_or_else(|| name.clone());
            detail = n8n_detail(&json, success);
            break;
        }
        *N8N_LAST.lock().unwrap() = Some(N8nExecution {
            id: id.clone(),
            workflow: name.clone(),
            status: status.to_string(),
            detail: detail.clone(),
        });
        (name, detail)
    };

    if fresh {
        log::line(format!("n8n execution {id} {status} · {name}"));
    }
    emit(&app, IntegrationUpdate {
        id: "integration_n8n",
        data: json!({ "id": id, "workflow": name, "status": status, "detail": detail }),
        error: None,
        event: fresh.then(|| IntegrationEvent { success, label: name, detail }),
    });
}

fn n8n_detail(json: &Value, success: bool) -> Option<String> {
    let result = json.get("data")?.get("resultData")?;
    if !success {
        if let Some(error) = result.get("error") {
            let message = error.get("message").and_then(Value::as_str).unwrap_or("");
            if let Some(node) = error.get("node").and_then(|n| n.get("name")).and_then(Value::as_str) {
                if !node.is_empty() {
                    return Some(format!("{node}\n{message}"));
                }
            }
            return Some(message.to_string());
        }
        let runs = result.get("runData")?.as_object()?;
        for (node, value) in runs {
            if let Some(message) = value
                .as_array()
                .and_then(|a| a.first())
                .and_then(|r| r.get("error"))
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
            {
                return Some(format!("{node}\n{message}"));
            }
        }
        return None;
    }

    let last_node = result.get("lastNodeExecuted")?.as_str()?;
    let items = result
        .get("runData")?
        .get(last_node)?
        .as_array()?
        .first()?
        .get("data")?
        .get("main")?
        .as_array()?
        .first()?
        .as_array()?;
    let count = items.len();
    let header = format!("→ {last_node} · {count} item{}", if count == 1 { "" } else { "s" });

    let fields = items
        .first()
        .and_then(|i| i.get("json"))
        .and_then(Value::as_object)
        .map(|obj| {
            obj.iter()
                .take(4)
                .map(|(k, v)| format!("{k}: {}", fmt_value(v)))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .filter(|s| !s.is_empty());

    Some(match fields {
        Some(f) => format!("{header}\n{f}"),
        None => header,
    })
}

fn fmt_value(v: &Value) -> String {
    match v {
        Value::String(s) => s.chars().take(50).collect(),
        Value::Array(a) => format!("[{}]", a.len()),
        Value::Object(_) => "{…}".into(),
        other => other.to_string(),
    }
}

pub(crate) fn find_terminal_execution(list: &[Value]) -> Option<&Value> {
    const TERMINAL: [&str; 5] = ["success", "error", "crashed", "canceled", "failed"];
    list.iter().find(|item| {
        item.get("status")
            .and_then(Value::as_str)
            .map(|s| TERMINAL.contains(&s))
            .unwrap_or(false)
    })
}

pub(crate) fn parse_execution_id(item: &Value) -> Option<String> {
    match item.get("id") {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gitea_calendar_keeps_full_weeks_and_yearly_totals() {
        let today = 20_000_i64;
        let activity = gitea_activity(&[
            json!({ "timestamp": (today - 300) * 86_400, "contributions": 5 }),
            json!({ "timestamp": today * 86_400_000, "contributions": 2 }),
        ], today as u64 * 86_400_000);
        assert_eq!(activity.total, 7);
        assert!(activity.weeks.iter().flatten().count() >= 365);
        for week in &activity.weeks {
            assert_eq!(week[0].weekday, 0);
            for (index, day) in week.iter().enumerate() {
                assert_eq!(day.weekday as usize, index);
            }
        }
        let last = activity.weeks.last().unwrap().last().unwrap();
        assert_eq!(last.count, 2);
    }




    #[test]
    fn gitlab_activity_builds_a_full_calendar_and_counts_events() {
        let events = vec![
            json!({ "created_at": "1970-01-01T12:00:00Z" }),
            json!({ "created_at": "1970-01-01T18:00:00Z" }),
        ];
        let activity = gitlab_activity(&events, 0);
        let days: Vec<_> = activity.weeks.iter().flatten().collect();
        assert!(days.len() >= 365);
        let first_day = days.iter().find(|day| day.date == "1970-01-01").unwrap();
        assert_eq!((first_day.count, first_day.level, first_day.weekday), (2, 2, 4));
        assert_eq!(activity.total, 2);
    }

    #[test]
    fn gitea_workflow_ci_maps_runs_and_conclusions() {
        assert_eq!(gitea_workflow_ci(Some("completed"), Some("success")), CiState::Success);
        assert_eq!(gitea_workflow_ci(Some("completed"), Some("failure")), CiState::Failure);
        assert_eq!(gitea_workflow_ci(Some("completed"), Some("timed_out")), CiState::Failure);
        assert_eq!(gitea_workflow_ci(Some("completed"), Some("cancelled")), CiState::Failure);
        assert_eq!(gitea_workflow_ci(Some("completed"), Some("skipped")), CiState::Success);
        assert_eq!(gitea_workflow_ci(Some("running"), None), CiState::Pending);
        assert_eq!(gitea_workflow_ci(Some("in_progress"), None), CiState::Pending);
        assert_eq!(gitea_workflow_ci(Some("queued"), None), CiState::Pending);
        assert_eq!(gitea_workflow_ci(Some("waiting"), None), CiState::Pending);
        assert_eq!(gitea_workflow_ci(None, Some("success")), CiState::Success);
        assert_eq!(gitea_workflow_ci(None, None), CiState::Unknown);
    }

    #[test]
    fn gitlab_ci_maps_pipeline_states() {
        assert_eq!(gitlab_ci(Some("success")), CiState::Success);
        assert_eq!(gitlab_ci(Some("running")), CiState::Pending);
        assert_eq!(gitlab_ci(Some("failed")), CiState::Failure);
        assert_eq!(gitlab_ci(None), CiState::Unknown);
    }

    #[test]
    fn github_card_data_sends_only_what_is_known() {
        let mut cache = GitHubCache::default();
        assert_eq!(github_card_data(&cache), json!({}));
        cache.stats = Some((12, 3400));
        assert_eq!(github_card_data(&cache), json!({ "totalRepos": 12, "totalStars": 3400 }));
        cache.activity = Some(GitHubActivity { total: 5, weeks: vec![], fetched_at: 9 });
        let data = github_card_data(&cache);
        assert_eq!(data["totalRepos"], json!(12));
        assert_eq!(data["activity"], json!({ "total": 5, "weeks": [], "fetchedAt": 9 }));
        assert!(data.get("pulse").is_none());
    }

    #[test]
    fn stripe_balance_does_not_mix_different_currencies() {
        let payload = json!({
            "available": [
                { "amount": 10000, "currency": "eur" },
                { "amount": 5000, "currency": "usd" }
            ],
            "pending": [
                { "amount": 2000, "currency": "eur" },
                { "amount": 3000, "currency": "usd" }
            ]
        });
        let (amount, currency) = parse_stripe_balance(&payload);
        assert_eq!(currency, "eur");
        assert_eq!(amount, 12000);
    }

    #[test]
    fn calculate_repo_pages_bounds_correctly() {
        assert_eq!(calculate_repo_pages(0), 1);
        assert_eq!(calculate_repo_pages(1), 1);
        assert_eq!(calculate_repo_pages(100), 1);
        assert_eq!(calculate_repo_pages(101), 2);
        assert_eq!(calculate_repo_pages(200), 2);
        assert_eq!(calculate_repo_pages(500), 5);
        assert_eq!(calculate_repo_pages(5000), 50);
        assert_eq!(calculate_repo_pages(9999), 50);
    }

    #[test]
    fn sum_repo_stars_sums_stargazers_count() {
        let repos = vec![
            json!({ "name": "repo1", "stargazers_count": 42 }),
            json!({ "name": "repo2", "stargazers_count": 10 }),
            json!({ "name": "repo3" }),
            json!({ "name": "repo4", "stargazers_count": 0 }),
        ];
        assert_eq!(sum_repo_stars(&repos), 52);
    }

    #[test]
    fn find_terminal_execution_skips_running_and_finds_terminal() {
        let list = vec![
            json!({ "id": "1", "status": "running" }),
            json!({ "id": "2", "status": "waiting" }),
            json!({ "id": "3", "status": "error" }),
            json!({ "id": "4", "status": "success" }),
        ];
        let term = find_terminal_execution(&list).unwrap();
        assert_eq!(term["id"], "3");
    }

    #[test]
    fn parse_execution_id_handles_string_and_number() {
        assert_eq!(parse_execution_id(&json!({ "id": "abc-123" })), Some("abc-123".to_string()));
        assert_eq!(parse_execution_id(&json!({ "id": 42 })), Some("42".to_string()));
        assert_eq!(parse_execution_id(&json!({ "foo": "bar" })), None);
    }

    #[test]
    fn extract_n8n_workflow_name_reads_workflow_data_or_fallbacks() {
        assert_eq!(
            extract_n8n_workflow_name(&json!({ "workflowData": { "name": "Deploy" } })),
            Some("Deploy".to_string())
        );
        assert_eq!(
            extract_n8n_workflow_name(&json!({ "workflowName": "Sync" })),
            Some("Sync".to_string())
        );
        assert_eq!(
            extract_n8n_workflow_name(&json!({ "name": "Backup" })),
            Some("Backup".to_string())
        );
        assert_eq!(extract_n8n_workflow_name(&json!({ "name": "" })), None);
    }

    #[test]
    fn is_new_after_empty_seed_marks_first_execution_as_new() {
        let key = "test_n8n_empty_seed";
        SEEN.0.lock().unwrap().remove(key);
        assert_eq!(is_new(key, ""), false);
        assert_eq!(is_new(key, "101"), true);
        assert_eq!(is_new(key, "101"), false);
        assert_eq!(is_new(key, "102"), true);
        SEEN.0.lock().unwrap().remove(key);
    }
}
