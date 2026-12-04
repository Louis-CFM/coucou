// Deterministic post-write & commit evidence verification.
// Direct pure-Rust port of OpenAdaptAI/OpenAdapt (`openadapt/_evidence.py`, MIT License,
// Copyright (c) 2023 MLDSAI Inc., Richard Abrich, and contributors).
//
// Decides whether text observed on a screen, DOM/AX tree, document, or command output
// truly proves a value or commit occurred. Only `Verdict::Match` counts as proof.

use std::collections::HashSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Verdict {
    Match,
    Mismatch,
    Ambiguous,
}

impl Verdict {
    pub fn passes(self) -> bool {
        matches!(self, Self::Match)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EvidenceKind {
    Auto,
    Text,
    Name,
    Code,
    Date,
    Number,
    Currency,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FieldEvidence {
    pub verdict: Verdict,
    pub basis: &'static str, // "label" | "whole" | "contained" | "absent"
    pub kind: &'static str,
    pub bound_values: Vec<String>,
}

const JOINERS: &[char] = &['-', ',', '.', '/', '@'];

fn is_wordish(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

fn left_ok(chars: &[char], start: usize) -> bool {
    if start == 0 {
        return true;
    }
    let prev = chars[start - 1];
    if is_wordish(prev) {
        return false;
    }
    if start >= 2 && is_wordish(chars[start - 2]) {
        if JOINERS.contains(&prev) {
            return false;
        }
        if prev == ':' && chars[start - 2].is_ascii_digit() && chars.get(start).is_some_and(char::is_ascii_digit) {
            return false;
        }
    }
    true
}

fn right_ok(chars: &[char], end: usize) -> bool {
    if end >= chars.len() {
        return true;
    }
    let nxt = chars[end];
    if is_wordish(nxt) {
        return false;
    }
    if end + 1 < chars.len() && is_wordish(chars[end + 1]) {
        if JOINERS.contains(&nxt) {
            return false;
        }
        if nxt == ':' && chars[end + 1].is_ascii_digit() && end > 0 && chars[end - 1].is_ascii_digit() {
            return false;
        }
    }
    true
}

fn norm_text(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

fn norm_code(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '-' | '.' | '/'))
        .flat_map(char::to_lowercase)
        .collect()
}

fn code_edges(s: &str) -> (String, String) {
    let trimmed = s.trim();
    let is_sep = |c: char| matches!(c, '-' | '.' | '/');
    let lead: String = trimmed.chars().take_while(|c| is_sep(*c)).collect();
    let trail_rev: String = trimmed.chars().rev().take_while(|c| is_sep(*c)).collect();
    let trail: String = trail_rev.chars().rev().collect();
    (lead, trail)
}

fn code_parts(s: &str) -> Vec<String> {
    let lower = s.to_lowercase();
    let mut parts = Vec::new();
    let mut cur = String::new();
    for ch in lower.chars() {
        if ch.is_whitespace() || matches!(ch, '-' | '.' | '/') {
            if !cur.is_empty() {
                parts.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        parts.push(cur);
    }
    parts
}

fn same_code_layout(a: &str, b: &str) -> bool {
    if code_edges(a) != code_edges(b) {
        return false;
    }
    let pa = code_parts(a);
    let pb = code_parts(b);
    if pa.len() < 2 || pb.len() < 2 {
        return true;
    }
    pa == pb
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct Ymd(i32, u32, u32);

fn is_leap(y: i32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
}

fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap(y) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

fn valid_ymd(y: i32, m: u32, d: u32) -> Option<Ymd> {
    if (1..=9999).contains(&y) && (1..=12).contains(&m) && (1..=days_in_month(y, m)).contains(&d) {
        Some(Ymd(y, m, d))
    } else {
        None
    }
}

fn month_from_name(s: &str) -> Option<u32> {
    match s.trim_end_matches('.').to_ascii_lowercase().as_str() {
        "jan" | "january" => Some(1),
        "feb" | "february" => Some(2),
        "mar" | "march" => Some(3),
        "apr" | "april" => Some(4),
        "may" => Some(5),
        "jun" | "june" => Some(6),
        "jul" | "july" => Some(7),
        "aug" | "august" => Some(8),
        "sep" | "sept" | "september" => Some(9),
        "oct" | "october" => Some(10),
        "nov" | "november" => Some(11),
        "dec" | "december" => Some(12),
        _ => None,
    }
}

fn parse_dates(raw: &str) -> HashSet<Ymd> {
    let mut out = HashSet::new();
    let cleaned = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        return out;
    }

    // Strip optional ISO timestamp tail: YYYY-MM-DD[T ]HH:MM...
    let date_head = if cleaned.len() >= 10
        && cleaned.as_bytes()[4] == b'-'
        && cleaned.as_bytes()[7] == b'-'
        && (cleaned.len() == 10 || matches!(cleaned.as_bytes()[10], b' ' | b'T'))
    {
        &cleaned[..10]
    } else {
        cleaned.as_str()
    };

    // YYYY-MM-DD or YYYY/MM/DD
    if date_head.len() == 10 && date_head.as_bytes()[..4].iter().all(u8::is_ascii_digit) {
        let sep = date_head.as_bytes()[4];
        if (sep == b'-' || sep == b'/') && date_head.as_bytes()[7] == sep {
            if let (Ok(y), Ok(m), Ok(d)) = (
                date_head[0..4].parse::<i32>(),
                date_head[5..7].parse::<u32>(),
                date_head[8..10].parse::<u32>(),
            ) {
                if let Some(ymd) = valid_ymd(y, m, d) {
                    out.insert(ymd);
                }
            }
        }
    }

    // YYYYMMDD
    if date_head.len() == 8 && date_head.bytes().all(|b| b.is_ascii_digit()) {
        if let (Ok(y), Ok(m), Ok(d)) = (
            date_head[0..4].parse::<i32>(),
            date_head[4..6].parse::<u32>(),
            date_head[6..8].parse::<u32>(),
        ) {
            if let Some(ymd) = valid_ymd(y, m, d) {
                out.insert(ymd);
            }
        }
    }

    // Numeric DD/MM/YYYY or MM/DD/YYYY (separators / - .)
    for sep in ['/', '-', '.'] {
        let parts: Vec<&str> = date_head.split(sep).collect();
        if parts.len() == 3
            && (1..=2).contains(&parts[0].len())
            && (1..=2).contains(&parts[1].len())
            && parts[2].len() == 4
            && parts.iter().all(|p| p.bytes().all(|b| b.is_ascii_digit()))
        {
            if let (Ok(a), Ok(b), Ok(y)) = (
                parts[0].parse::<u32>(),
                parts[1].parse::<u32>(),
                parts[2].parse::<i32>(),
            ) {
                if let Some(ymd) = valid_ymd(y, b, a) {
                    out.insert(ymd);
                }
                if let Some(ymd) = valid_ymd(y, a, b) {
                    out.insert(ymd);
                }
            }
        }
    }

    // Month-name formats: "Nov 29, 2026", "29 Nov 2026", "29-Nov-2026"
    let tokens: Vec<String> = date_head
        .replace(',', " ")
        .split(|c: char| c.is_whitespace() || c == '-')
        .filter(|p| !p.is_empty())
        .map(str::to_string)
        .collect();
    if tokens.len() == 3 {
        if let Some(m) = month_from_name(&tokens[0]) {
            if let (Ok(d), Ok(y)) = (tokens[1].parse::<u32>(), tokens[2].parse::<i32>()) {
                if let Some(ymd) = valid_ymd(y, m, d) {
                    out.insert(ymd);
                }
            }
        }
        if let Some(m) = month_from_name(&tokens[1]) {
            if let (Ok(d), Ok(y)) = (tokens[0].parse::<u32>(), tokens[2].parse::<i32>()) {
                if let Some(ymd) = valid_ymd(y, m, d) {
                    out.insert(ymd);
                }
            }
        }
    }

    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedAmount {
    scaled: i128, // scaled by 10^9
    currency: Option<&'static str>,
}

const SCALE_POW: u32 = 9;

fn detect_currency(tok: &str) -> Option<&'static str> {
    match tok.to_ascii_uppercase().as_str() {
        "$" | "USD" => Some("USD"),
        "€" | "EUR" => Some("EUR"),
        "£" | "GBP" => Some("GBP"),
        "¥" | "JPY" => Some("JPY"),
        "CAD" => Some("CAD"),
        _ => None,
    }
}

fn parse_amount(raw: &str) -> Option<ParsedAmount> {
    let mut s = raw.trim();
    if s.is_empty() {
        return None;
    }

    let mut pre_cur: Option<&'static str> = None;
    let mut post_cur: Option<&'static str> = None;

    for sym in ["$", "€", "£", "¥", "USD", "CAD", "EUR", "GBP"] {
        if s.len() >= sym.len() && s[..sym.len()].eq_ignore_ascii_case(sym) {
            pre_cur = detect_currency(sym);
            s = s[sym.len()..].trim_start();
            break;
        }
    }

    for sym in ["USD", "CAD", "EUR", "GBP"] {
        if s.len() >= sym.len() && s[s.len() - sym.len()..].eq_ignore_ascii_case(sym) {
            post_cur = detect_currency(sym);
            s = s[..s.len() - sym.len()].trim_end();
            break;
        }
    }

    if pre_cur.is_some() && post_cur.is_some() {
        return None;
    }

    let open = s.starts_with('(');
    let close = s.ends_with(')');
    if open != close {
        return None;
    }
    if open {
        s = s[1..s.len() - 1].trim();
    }

    let mut neg = open;
    if let Some(rest) = s.strip_prefix('-') {
        neg = true;
        s = rest.trim_start();
    } else if let Some(rest) = s.strip_prefix('+') {
        s = rest.trim_start();
    }

    if s.is_empty() {
        return None;
    }

    // Check currency symbol after sign as well (`-$250.00`)
    if pre_cur.is_none() && post_cur.is_none() {
        for sym in ["$", "€", "£", "¥"] {
            if let Some(rest) = s.strip_prefix(sym) {
                pre_cur = detect_currency(sym);
                s = rest.trim_start();
                break;
            }
        }
    }

    // Validate number forms: digits, grouped 1,234.56, or European comma decimal d+,dd
    let normalized = if is_euro_comma_decimal(s) {
        s.replace(',', ".")
    } else if is_grouped_or_plain_number(s) {
        s.replace(',', "")
    } else {
        return None;
    };

    let mut split = normalized.split('.');
    let int_part = split.next()?;
    let frac_part = split.next().unwrap_or("");
    if split.next().is_some() || int_part.is_empty() {
        return None;
    }
    let int_val: i128 = int_part.parse().ok()?;
    if frac_part.len() > SCALE_POW as usize {
        return None;
    }
    let frac_val: i128 = if frac_part.is_empty() {
        0
    } else {
        let parsed: i128 = frac_part.parse().ok()?;
        let mul = 10_i128.pow(SCALE_POW - frac_part.len() as u32);
        parsed.checked_mul(mul)?
    };
    let mag = int_val.checked_mul(10_i128.pow(SCALE_POW))?.checked_add(frac_val)?;
    Some(ParsedAmount {
        scaled: if neg { -mag } else { mag },
        currency: pre_cur.or(post_cur),
    })
}

fn is_euro_comma_decimal(s: &str) -> bool {
    let Some((l, r)) = s.split_once(',') else {
        return false;
    };
    !l.is_empty()
        && l.bytes().all(|b| b.is_ascii_digit())
        && r.len() == 2
        && r.bytes().all(|b| b.is_ascii_digit())
}

fn is_grouped_or_plain_number(s: &str) -> bool {
    let (main, dec) = s.split_once('.').unwrap_or((s, ""));
    if s.contains('.') && (dec.is_empty() || !dec.bytes().all(|b| b.is_ascii_digit())) {
        return false;
    }
    if main.contains(',') {
        let groups: Vec<&str> = main.split(',').collect();
        if !(1..=3).contains(&groups[0].len()) || !groups[0].bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
        groups[1..].iter().all(|g| g.len() == 3 && g.bytes().all(|b| b.is_ascii_digit()))
    } else {
        !main.is_empty() && main.bytes().all(|b| b.is_ascii_digit())
    }
}

fn is_plain_number_str(s: &str) -> bool {
    let s = s.trim();
    let unsigned = s.strip_prefix(['+', '-']).unwrap_or(s);
    is_grouped_or_plain_number(unsigned)
}

fn has_leading_zero_id(s: &str) -> bool {
    let mut t = s.trim();
    if let Some(inner) = t.strip_prefix('(').and_then(|x| x.strip_suffix(')')) {
        t = inner.trim();
    }
    for sym in ["$", "€", "£", "¥"] {
        t = t.strip_prefix(sym).unwrap_or(t).trim_start();
    }
    t = t.strip_prefix(['+', '-']).unwrap_or(t);
    let b = t.as_bytes();
    b.len() >= 2 && b[0] == b'0' && b[1].is_ascii_digit()
}

pub fn infer_kind(value: &str) -> &'static str {
    let stripped = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if !parse_dates(&stripped).is_empty()
        && (stripped.contains('/') || stripped.contains('-') || stripped.contains('.') || stripped.contains(' '))
    {
        return "date";
    }
    if let Some(amt) = parse_amount(&stripped) {
        if amt.currency.is_some() {
            return "currency";
        }
    }
    if is_plain_number_str(&stripped) && !has_leading_zero_id(&stripped) {
        return "number";
    }
    if !stripped.is_empty()
        && !stripped.contains(' ')
        && stripped.chars().any(|c| c.is_ascii_digit())
        && stripped.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '/' | '#'))
    {
        return "code";
    }
    "text"
}

fn resolve_kind(kind: EvidenceKind, expected: &str) -> &'static str {
    match kind {
        EvidenceKind::Auto => infer_kind(expected),
        EvidenceKind::Text => "text",
        EvidenceKind::Name => "name",
        EvidenceKind::Code => "code",
        EvidenceKind::Date => "date",
        EvidenceKind::Number => "number",
        EvidenceKind::Currency => "currency",
    }
}

fn same_number(observed: &str, expected: &str, kind: &str) -> Verdict {
    if has_leading_zero_id(observed) || has_leading_zero_id(expected) {
        return if observed.trim() == expected.trim() {
            Verdict::Match
        } else {
            Verdict::Mismatch
        };
    }
    let Some(want) = parse_amount(expected) else {
        return Verdict::Mismatch;
    };
    let Some(seen) = parse_amount(observed) else {
        return Verdict::Mismatch;
    };
    if kind == "number" && !is_plain_number_str(expected) && want.currency.is_none() {
        return Verdict::Mismatch;
    }
    if seen.scaled != want.scaled {
        return Verdict::Mismatch;
    }
    if let (Some(c1), Some(c2)) = (seen.currency, want.currency) {
        if c1 != c2 {
            return Verdict::Mismatch;
        }
    }
    Verdict::Match
}

fn compare_whole(observed: &str, expected: &str, kind: &str) -> Verdict {
    if observed.trim().is_empty() || expected.trim().is_empty() {
        return Verdict::Mismatch;
    }
    match kind {
        "date" => {
            if norm_text(observed) == norm_text(expected) {
                return Verdict::Match;
            }
            let seen = parse_dates(observed);
            let want = parse_dates(expected);
            if seen.is_empty() || want.is_empty() || seen.is_disjoint(&want) {
                return Verdict::Mismatch;
            }
            if seen.len() == 1 && want.len() == 1 {
                Verdict::Match
            } else {
                Verdict::Ambiguous
            }
        }
        "number" | "currency" => same_number(observed, expected, kind),
        "code" => {
            let s = norm_code(observed);
            let w = norm_code(expected);
            if !w.is_empty() && s == w && same_code_layout(observed, expected) {
                Verdict::Match
            } else {
                Verdict::Mismatch
            }
        }
        _ => {
            if norm_text(observed) == norm_text(expected) {
                Verdict::Match
            } else {
                Verdict::Mismatch
            }
        }
    }
}

fn find_phrase_spans(value: &str, text: &str) -> Vec<(usize, usize)> {
    let parts: Vec<String> = value.split_whitespace().map(|s| s.to_lowercase()).collect();
    if parts.is_empty() || text.is_empty() {
        return Vec::new();
    }
    let chars: Vec<char> = text.chars().collect();
    let lower_chars: Vec<char> = chars.iter().flat_map(|c| c.to_lowercase()).collect();
    if lower_chars.len() != chars.len() {
        // Fallback byte-safe lowercase on BMP when lengths differ
    }

    let mut out = Vec::new();
    let text_lower = text.to_lowercase();
    let char_offsets: Vec<(usize, char)> = text.char_indices().collect();

    // Walk char indices finding sequence of `parts` separated by whitespace
    let mut idx = 0usize;
    while idx < char_offsets.len() {
        let start_byte = char_offsets[idx].0;
        let slice = &text_lower[start_byte..];
        let mut cur_rel = 0usize;
        let mut matched = true;
        for (pi, part) in parts.iter().enumerate() {
            if pi > 0 {
                let ws_len = slice[cur_rel..]
                    .chars()
                    .take_while(|c| c.is_whitespace())
                    .map(char::len_utf8)
                    .sum::<usize>();
                if ws_len == 0 {
                    matched = false;
                    break;
                }
                cur_rel += ws_len;
            }
            if !slice[cur_rel..].starts_with(part.as_str()) {
                matched = false;
                break;
            }
            cur_rel += part.len();
        }
        if matched && cur_rel > 0 {
            let end_byte = start_byte + cur_rel;
            let end_char_idx = text[..end_byte].chars().count();
            if left_ok(&chars, idx) && right_ok(&chars, end_char_idx) {
                out.push((start_byte, end_byte));
            }
        }
        idx += 1;
    }
    out
}

fn extract_numeric_spans(text: &str) -> Vec<(String, usize, usize)> {
    let chars: Vec<char> = text.chars().collect();
    let char_bytes: Vec<usize> = text.char_indices().map(|(b, _)| b).collect();
    let mut out = Vec::new();
    let mut i = 0usize;

    while i < chars.len() {
        // Candidate start: currency symbol, sign, or digit
        let starts_num = chars[i].is_ascii_digit()
            || matches!(chars[i], '$' | '€' | '£' | '¥' | '+' | '-');
        if !starts_num {
            i += 1;
            continue;
        }
        let mut j = i;
        while j < chars.len()
            && (chars[j].is_ascii_alphanumeric()
                || matches!(chars[j], '$' | '€' | '£' | '¥' | '+' | '-' | ',' | '.' | ' '))
        {
            // Stop before two spaces or newline-like gaps
            if chars[j] == ' ' && j + 1 < chars.len() && chars[j + 1] == ' ' {
                break;
            }
            j += 1;
        }
        // Shrink right until `parse_amount` succeeds
        let mut best: Option<(String, usize, usize)> = None;
        for end_c in (i + 1..=j).rev() {
            let mut s_c = i;
            let mut e_c = end_c;
            if s_c > 0 && e_c < chars.len() && chars[s_c - 1] == '(' && chars[e_c] == ')' {
                s_c -= 1;
                e_c += 1;
            }
            let b_start = char_bytes[s_c];
            let b_end = char_bytes.get(e_c).copied().unwrap_or(text.len());
            let cand = text[b_start..b_end].trim();
            if !cand.is_empty() && parse_amount(cand).is_some() && left_ok(&chars, s_c) && right_ok(&chars, e_c) {
                best = Some((cand.to_string(), s_c, e_c));
                break;
            }
        }
        if let Some((tok, s_c, e_c)) = best {
            out.push((tok, s_c, e_c));
            i = e_c;
        } else {
            i += 1;
        }
    }
    out
}

fn token_count(expected: &str, text: &str, kind: &str) -> usize {
    if matches!(kind, "number" | "currency") {
        return extract_numeric_spans(text)
            .into_iter()
            .filter(|(tok, _, _)| same_number(tok, expected, kind).passes())
            .count();
    }
    if kind == "date" {
        let want = parse_dates(expected);
        if want.is_empty() {
            return 0;
        }
        let mut count = 0usize;
        for tok in text.split(|c: char| !(c.is_alphanumeric() || matches!(c, '-' | '.' | '/'))) {
            if !tok.is_empty() && !parse_dates(tok).is_disjoint(&want) {
                count += 1;
            }
        }
        return count.max(find_phrase_spans(expected, text).len());
    }
    find_phrase_spans(expected, text).len()
}

fn units_only(rest: &str) -> bool {
    const UNITS: &[&str] = &[
        "mg", "mcg", "ug", "µg", "g", "kg", "lb", "lbs", "oz", "ml", "l", "dl", "cc", "u", "iu",
        "unit", "units", "mmol", "meq", "%", "tab", "tabs", "tablet", "tablets", "cap", "caps",
        "capsule", "capsules", "dose", "doses", "puff", "puffs", "drop", "drops", "h", "hr",
        "hrs", "hour", "hours", "min", "mins", "minute", "minutes", "d", "day", "days", "wk",
        "week", "weeks", "mo", "month", "months", "yr", "yrs", "year", "years", "mm", "cm", "m",
        "km", "in", "ft", "m2", "mmhg", "bpm", "ea", "each", "usd", "cad", "eur", "gbp",
    ];
    let trimmed = rest.trim().trim_end_matches('.');
    trimmed
        .split_whitespace()
        .flat_map(|t| t.split('/'))
        .all(|part| UNITS.contains(&part.to_ascii_lowercase().as_str()))
}

fn strip_field_cell_has_modifier(prefix: &str) -> bool {
    // Reject if prefix before label has alphanumeric/underscore words without closing hard sep
    let last_hard = prefix.rfind(|c: char| matches!(c, '\n' | '\r' | '|' | ';' | '\t' | '{'));
    let seg_start = last_hard.map(|p| p + 1).unwrap_or(0);
    if prefix[seg_start..].chars().any(char::is_alphanumeric) {
        return true;
    }
    if let Some(sep_idx) = last_hard {
        let sep_ch = prefix[sep_idx..].chars().next().unwrap_or(' ');
        if matches!(sep_ch, '|' | ';' | '\t') {
            let prev_hard = prefix[..sep_idx].rfind(|c: char| matches!(c, '\n' | '\r' | '|' | ';' | '\t' | '{'));
            let cell_start = prev_hard.map(|p| p + 1).unwrap_or(0);
            let cell = &prefix[cell_start..sep_idx];
            let has_word = cell.chars().any(char::is_alphanumeric);
            let has_value = cell
                .split_once([':', '=', '#'])
                .is_some_and(|(_, r)| !r.trim().is_empty());
            if has_word && !has_value {
                return true;
            }
        }
    }
    false
}

fn bound_values(text: &str, label: &str) -> Vec<String> {
    let clean_label = label.trim().trim_end_matches([':', '=', '#']);
    let parts: Vec<String> = clean_label.split_whitespace().map(|p| p.to_lowercase()).collect();
    if parts.is_empty() || text.is_empty() {
        return Vec::new();
    }
    let lower = text.to_lowercase();
    let mut values = Vec::new();

    for (start_byte, _) in text.char_indices() {
        let slice = &lower[start_byte..];
        let mut rel = 0usize;
        let mut matched = true;
        for (i, part) in parts.iter().enumerate() {
            if i > 0 {
                let ws = slice[rel..]
                    .chars()
                    .take_while(|c| c.is_whitespace())
                    .map(char::len_utf8)
                    .sum::<usize>();
                if ws == 0 {
                    matched = false;
                    break;
                }
                rel += ws;
            }
            if !slice[rel..].starts_with(part.as_str()) {
                matched = false;
                break;
            }
            rel += part.len();
        }
        if !matched {
            continue;
        }
        // Boundaries around label
        let prev_ch = text[..start_byte].chars().next_back();
        if prev_ch.is_some_and(|c| is_wordish(c) || c == '-') {
            continue;
        }
        let end_label = start_byte + rel;
        let after_label = &text[end_label..];
        if after_label.chars().next().is_some_and(|c| is_wordish(c) || c == '-') {
            continue;
        }

        // Expect `:` / `=` / `#` / `\t` / newline after optional quotes & horizontal spaces
        let mut tail = after_label;
        if tail.starts_with('"') || tail.starts_with('\'') {
            tail = &tail[1..];
        }
        let hspaces = tail
            .chars()
            .take_while(|c| *c == ' ' || *c == '\t')
            .map(char::len_utf8)
            .sum::<usize>();
        let sep_slice = &tail[hspaces..];
        let rest_after_sep = if let Some(r) = sep_slice.strip_prefix([':', '=', '#']) {
            r.trim_start_matches([' ', '\t'])
        } else if tail.starts_with('\t') {
            tail.trim_start_matches([' ', '\t'])
        } else if let Some(nl_rest) = sep_slice.strip_prefix('\n') {
            let line_start = text[..start_byte].rfind('\n').map(|p| p + 1).unwrap_or(0);
            if !text[line_start..start_byte].trim().is_empty() {
                continue;
            }
            nl_rest.trim_start_matches([' ', '\t'])
        } else {
            continue;
        };

        if strip_field_cell_has_modifier(&text[..start_byte]) {
            continue;
        }

        let extracted = if rest_after_sep.starts_with('"') || rest_after_sep.starts_with('\'') {
            let q = rest_after_sep.chars().next().unwrap();
            rest_after_sep[1..]
                .find(q)
                .map(|end_q| rest_after_sep[1..1 + end_q].trim().to_string())
                .unwrap_or_default()
        } else {
            let bytes = rest_after_sep.as_bytes();
            let mut end = rest_after_sep.len();
            for idx in 0..bytes.len() {
                if matches!(bytes[idx], b'\r' | b'\n' | b'|' | b';' | b'\t') {
                    end = idx;
                    break;
                }
                if bytes[idx] == b' ' && idx + 1 < bytes.len() && bytes[idx + 1] == b' ' {
                    end = idx;
                    break;
                }
            }
            rest_after_sep[..end].trim().to_string()
        };

        if !extracted.is_empty() {
            values.push(extracted);
        }
    }
    values
}

fn compare_bound(bound: &str, expected: &str, kind: &str) -> Verdict {
    if matches!(kind, "number" | "currency") {
        let chars: Vec<char> = bound.chars().collect();
        let numbers = extract_numeric_spans(bound);
        if numbers.is_empty() {
            return Verdict::Mismatch;
        }
        let verdicts: Vec<Verdict> = numbers
            .iter()
            .map(|(tok, _, _)| same_number(tok, expected, kind))
            .collect();
        if numbers.len() > 1 {
            return if verdicts.contains(&Verdict::Match) {
                Verdict::Ambiguous
            } else {
                Verdict::Mismatch
            };
        }
        let (_, s_c, e_c) = &numbers[0];
        let rest_left: String = chars[..*s_c].iter().collect();
        let rest_right: String = chars[*e_c..].iter().collect();
        let surrounding = format!("{rest_left} {rest_right}");
        if verdicts[0] == Verdict::Match && !units_only(&surrounding) {
            return Verdict::Ambiguous;
        }
        return verdicts[0];
    }

    let whole = compare_whole(bound, expected, kind);
    if whole != Verdict::Mismatch {
        return whole;
    }
    if kind == "code" && expected.split_whitespace().count() == 1 {
        let mut parts = bound.split_whitespace();
        if let Some(first) = parts.next() {
            let trimmed_first = first.trim_matches(|c: char| ".,:;!?()[]{}\"'".contains(c));
            if compare_whole(trimmed_first, expected, kind) == Verdict::Match {
                if parts.next().is_some() {
                    return Verdict::Ambiguous;
                }
                return Verdict::Match;
            }
        }
    }
    if token_count(expected, bound, kind) > 0 {
        return Verdict::Ambiguous;
    }
    Verdict::Mismatch
}

pub fn evaluate_field(
    expected: &str,
    observed_text: &str,
    label: Option<&str>,
    kind: EvidenceKind,
) -> FieldEvidence {
    let resolved = resolve_kind(kind, expected);
    if expected.trim().is_empty() {
        return FieldEvidence {
            verdict: Verdict::Mismatch,
            basis: "absent",
            kind: resolved,
            bound_values: Vec::new(),
        };
    }

    if let Some(lbl) = label.filter(|l| !l.trim().is_empty()) {
        let bound = bound_values(observed_text, lbl);
        if !bound.is_empty() {
            let verdicts: HashSet<Verdict> = bound
                .iter()
                .map(|b| compare_bound(b, expected, resolved))
                .collect();
            let distinct_vals: HashSet<String> = bound.iter().map(|b| norm_text(b)).collect();
            let verdict = if verdicts.len() == 1 && verdicts.contains(&Verdict::Match) {
                Verdict::Match
            } else if distinct_vals.len() > 1 || verdicts.contains(&Verdict::Ambiguous) {
                Verdict::Ambiguous
            } else {
                Verdict::Mismatch
            };
            return FieldEvidence {
                verdict,
                basis: "label",
                kind: resolved,
                bound_values: bound,
            };
        }
    }

    let whole = compare_whole(observed_text, expected, resolved);
    if whole != Verdict::Mismatch {
        return FieldEvidence {
            verdict: whole,
            basis: "whole",
            kind: resolved,
            bound_values: Vec::new(),
        };
    }
    if token_count(expected, observed_text, resolved) > 0 {
        return FieldEvidence {
            verdict: Verdict::Ambiguous,
            basis: "contained",
            kind: resolved,
            bound_values: Vec::new(),
        };
    }
    FieldEvidence {
        verdict: Verdict::Mismatch,
        basis: "absent",
        kind: resolved,
        bound_values: Vec::new(),
    }
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn match_field(expected: &str, observed_text: &str, label: Option<&str>, kind: EvidenceKind) -> Verdict {
    evaluate_field(expected, observed_text, label, kind).verdict
}

const MODAL_WORDS: &[&str] = &[
    "should", "will", "would", "shall", "must", "can", "could", "might", "need", "needs",
    "needed", "pending", "awaiting", "waiting", "required", "requires", "please", "if", "once",
    "when", "unless", "until",
];

const MODAL_PHRASES: &[&str] = &["to be", "are you sure", "going to", "about to", "ready to"];

const NEGATION_WORDS: &[&str] = &[
    "not", "no", "never", "none", "nothing", "cannot", "unable", "fail", "fails", "failed",
    "failure", "without", "error", "errors", "missing", "invalid", "rejected", "denied",
    "declined", "void", "voided", "cancelled", "canceled", "reverted", "undone", "discarded",
    "aborted", "draft", "undo", "previously", "before", "outbox", "queued",
];

const CONTROL_WORDS: &[&str] = &["confirm", "cancel", "ok", "sign", "yes"];

fn tokenize_words_lower(s: &str) -> Vec<String> {
    s.split(|c: char| !(c.is_alphanumeric() || c == '\''))
        .filter(|w| !w.is_empty())
        .map(|w| w.to_lowercase())
        .collect()
}

fn contains_negation_word(text: &str) -> bool {
    let lower = text.to_lowercase();
    if lower.contains("rolled back") || lower.contains("by another") {
        return true;
    }
    let words = tokenize_words_lower(text);
    for (idx, w) in words.iter().enumerate() {
        // Ignore "No." / "No:" abbreviation (handled by stripping punctuation when not bare "no")
        if w == "no" {
            // Check raw text for "No." / "No:" / "No #"
            let is_abbrev = lower.contains("no.") || lower.contains("no:") || lower.contains("no #");
            if is_abbrev {
                continue;
            }
        }
        if NEGATION_WORDS.contains(&w.as_str()) || w.ends_with("n't") {
            return true;
        }
        if w == "0"
            && words
                .get(idx + 1)
                .is_some_and(|n| matches!(n.as_str(), "of" | "record" | "records" | "item" | "items" | "row" | "rows" | "change" | "changes"))
        {
            return true;
        }
    }
    false
}

pub fn has_negation_or_modal(text: &str) -> bool {
    if text.contains('?') {
        return true;
    }
    if contains_negation_word(text) {
        return true;
    }
    let lower = text.to_lowercase();
    if MODAL_PHRASES.iter().any(|p| lower.contains(p)) {
        return true;
    }
    let words = tokenize_words_lower(text);
    words.iter().enumerate().any(|(i, w)| {
        if w == "may" {
            // Avoid flagging dates like "May 29"
            return !words.get(i + 1).is_some_and(|n| n.chars().all(|c| c.is_ascii_digit()));
        }
        MODAL_WORDS.contains(&w.as_str())
    })
}

fn line_bounds(text: &str, pos: usize) -> (usize, usize) {
    let start = text[..pos].rfind('\n').map(|p| p + 1).unwrap_or(0);
    let end = text[pos..].find('\n').map(|p| pos + p).unwrap_or(text.len());
    (start, end)
}

/// Checks whether `after_text` affirms `phrase` as a new plain commit confirmation
/// (e.g., `"Saved"`, `"Signed"`), rejecting negation/modal/control-label ambiguity.
pub fn phrase_affirmed(before_text: &str, after_text: &str, phrase: &str) -> Verdict {
    if phrase.trim().is_empty() {
        return Verdict::Mismatch;
    }
    if !find_phrase_spans(phrase, before_text).is_empty() {
        return Verdict::Ambiguous;
    }
    let spans = find_phrase_spans(phrase, after_text);
    if spans.is_empty() {
        return Verdict::Mismatch;
    }
    for (start, end) in spans {
        let (ls, le) = line_bounds(after_text, start);
        let same_line = format!("{} {}", &after_text[ls..start], &after_text[end..le]);
        let above = if ls > 0 {
            let (ps, _) = line_bounds(after_text, ls - 1);
            &after_text[ps..ls - 1]
        } else {
            ""
        };
        let below = if le < after_text.len() {
            let (_, ne) = line_bounds(after_text, (le + 1).min(after_text.len()));
            &after_text[(le + 1).min(after_text.len())..ne]
        } else {
            ""
        };
        for ctx in [same_line.as_str(), above, below] {
            if has_negation_or_modal(ctx) {
                return Verdict::Ambiguous;
            }
            if tokenize_words_lower(ctx)
                .iter()
                .any(|w| CONTROL_WORDS.contains(&w.as_str()))
            {
                return Verdict::Ambiguous;
            }
        }
    }

    let old_lines: HashSet<String> = before_text.lines().map(norm_text).collect();
    for line in after_text.lines() {
        if !old_lines.contains(&norm_text(line)) && contains_negation_word(line) {
            return Verdict::Ambiguous;
        }
    }
    Verdict::Match
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn openadapt_corpus_adversarial_cases() {
        assert_eq!(match_field("250", "Total $1,250.00", None, EvidenceKind::Auto), Verdict::Mismatch);
        assert_eq!(match_field("250", "Total: $1,250.00", Some("Total"), EvidenceKind::Number), Verdict::Mismatch);
        assert_eq!(match_field("2026-11", "2026-11-29", None, EvidenceKind::Auto), Verdict::Mismatch);
        assert_eq!(match_field("2026-11", "Visit date: 2026-11-29", None, EvidenceKind::Auto), Verdict::Mismatch);
        assert_eq!(match_field("John Smith", "Patient: John Smith-Jones", Some("Patient"), EvidenceKind::Name), Verdict::Mismatch);
        assert_eq!(
            match_field("MRN-104", "Worklist: MRN-104 Jane Doe | Open chart: MRN-207 Bob Roe", Some("MRN"), EvidenceKind::Code),
            Verdict::Ambiguous
        );
        assert_eq!(
            match_field("5", "Dose: 5 mg", Some("Dose"), EvidenceKind::Number),
            Verdict::Match
        );
        assert_eq!(
            match_field("007", "Badge: 007", Some("Badge"), EvidenceKind::Code),
            Verdict::Match
        );
        assert_eq!(
            match_field("007", "7", None, EvidenceKind::Number),
            Verdict::Mismatch
        );
        assert_eq!(
            match_field("Nov 29, 2026", "Date: 2026-11-29", Some("Date"), EvidenceKind::Date),
            Verdict::Match
        );
        assert_eq!(
            match_field("2026-03-04", "Date: 03/04/2026", Some("Date"), EvidenceKind::Date),
            Verdict::Ambiguous
        );
    }

    #[test]
    fn commit_phrase_rejects_modals_negations_and_buttons() {
        assert_eq!(phrase_affirmed("Editing report", "Saved", "Saved"), Verdict::Match);
        assert_eq!(phrase_affirmed("Saved draft", "Saved", "Saved"), Verdict::Ambiguous);
        assert_eq!(phrase_affirmed("", "Not saved due to error", "Saved"), Verdict::Ambiguous);
        assert_eq!(phrase_affirmed("", "Save changes?\nConfirm  Cancel", "Save changes"), Verdict::Ambiguous);
        assert_eq!(phrase_affirmed("", "Saved\nError: disk full", "Saved"), Verdict::Ambiguous);
    }
}
