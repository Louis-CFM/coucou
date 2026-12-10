// Memory search from the phone (cap `memory`, read only). The Memory itself is brain.rs, the same one the Coucou
// window searches; this only asks it a question for a paired phone and keeps what the phone may see: a title, a short
// snippet, a date and the source. The id, the link and the project never leave the computer. Neither the question nor
// what was found is logged.

use std::time::Duration;

use serde::Deserialize;

use crate::brain;
use crate::phone_link::hub::MemoryItem;

const MIN_QUERY_CHARS: usize = 3;
const MAX_QUERY_CHARS: usize = 200;
const PAGE: usize = 20;
/// A phone gives up after 15 seconds, so the answer has to be in before that.
const SEARCH_TIMEOUT: Duration = Duration::from_secs(12);

/// A query as brain gets it: control characters are spaces, trimmed, at most MAX_QUERY_CHARS characters; None when it
/// is shorter than brain's own minimum.
fn clean_query(query: &str) -> Option<String> {
    let spaced: String = query.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let q: String = spaced.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_QUERY_CHARS).collect();
    (q.chars().count() >= MIN_QUERY_CHARS).then_some(q)
}

/// `brain search --json --limit N --source code -- <query>`: Claude Code sessions only. The query comes after `--`, so
/// one that starts with a dash is a search, never an option.
fn search_args(query: &str) -> Vec<String> {
    ["search", "--json", "--limit", &PAGE.to_string(), "--source", "code", "--", query].map(String::from).to_vec()
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Answer {
    results: Vec<Found>,
    error: Option<String>,
}

/// brain's field names are French. `id`, `lien` and `projet` are read by nobody here but the filter on `id`.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Found {
    id: String,
    titre: String,
    source: String,
    date: String,
    extrait: String,
}

/// brain's output (its JSON is the last line that starts with `{`) into what a phone gets. The hub cuts titles and
/// snippets again.
fn phone_items(out: &str) -> Result<Vec<MemoryItem>, &'static str> {
    let line = out.lines().rev().map(str::trim).find(|l| l.starts_with('{')).ok_or("failed")?;
    let answer: Answer = serde_json::from_str(line).map_err(|_| "failed")?;
    match answer.error.as_deref() {
        Some("index_missing") => return Err("unavailable"),
        Some("query_too_short") => return Err("bad_query"),
        Some(_) => return Err("failed"),
        None => {}
    }
    Ok(answer
        .results
        .into_iter()
        .filter(|r| !r.id.is_empty())
        .map(|r| MemoryItem {
            title: r.titre,
            snippet: r.extrait,
            date: r.date,
            source: if r.source == "claude" { "claude".into() } else { "code".into() },
        })
        .collect())
}

/// A phone's search. Only ever called while the switch is on (the hub checks it). Node or brain missing is
/// `unavailable`. Blocking: the phone link calls it from a blocking thread.
pub fn search(query: &str) -> Result<Vec<MemoryItem>, &'static str> {
    let query = clean_query(query).ok_or("bad_query")?;
    tauri::async_runtime::block_on(async {
        match tokio::time::timeout(SEARCH_TIMEOUT, brain::run(search_args(&query), None)).await {
            Ok(Ok(out)) => phone_items(&out),
            Ok(Err(e)) if e == "node" || e == "brain" => Err("unavailable"),
            _ => Err("failed"),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_query_is_one_clean_line_of_at_least_three_characters() {
        assert_eq!(clean_query("  login\n\tbug  "), Some("login bug".into()));
        assert_eq!(clean_query("ab"), None);
        assert_eq!(clean_query(&"x".repeat(500)).unwrap().len(), MAX_QUERY_CHARS);
    }

    #[test]
    fn the_query_is_one_argument_after_the_dashes() {
        let args = search_args("--help; rm -rf /");
        assert_eq!(args[args.len() - 2..], ["--".to_string(), "--help; rm -rf /".to_string()]);
    }

    #[test]
    fn the_phone_never_gets_the_id_the_link_or_the_project() {
        let out = "reading the index\n{\"total\":1,\"results\":[{\"id\":\"7f3a\",\"titre\":\"Fix the login bug\",\"source\":\"code\",\"date\":\"2026-12-01\",\"extrait\":\"the token expires\",\"lien\":\"C:\\\\Users\\\\someone\\\\secret.jsonl\",\"projet\":\"hidden-project\"}]}\n";
        let items = phone_items(out).unwrap();
        assert_eq!(items, vec![MemoryItem { title: "Fix the login bug".into(), snippet: "the token expires".into(), date: "2026-12-01".into(), source: "code".into() }]);
        let seen = format!("{items:?}");
        for secret in ["7f3a", "someone", "hidden-project"] {
            assert!(!seen.contains(secret), "{secret} would leave the computer");
        }
    }

    #[test]
    fn brains_errors_are_named_and_anything_else_is_a_failure() {
        assert_eq!(phone_items("{\"error\":\"index_missing\"}"), Err("unavailable"));
        assert_eq!(phone_items("{\"error\":\"query_too_short\"}"), Err("bad_query"));
        assert_eq!(phone_items("{\"error\":\"boom\"}"), Err("failed"));
        assert_eq!(phone_items("not json"), Err("failed"));
    }
}
