// « OK Coucou »: hearing the wake phrase in what Parakeet wrote, and telling
// speech from silence on the microphone. Nothing here touches the OS.

/// Lower case, accents gone, everything but letters and digits a space.
pub fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars().flat_map(char::to_lowercase) {
        let base = match c {
            'à' | 'á' | 'â' | 'ä' | 'ã' | 'å' => 'a',
            'ç' => 'c',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ò' | 'ó' | 'ô' | 'ö' | 'õ' => 'o',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            'ÿ' | 'ý' => 'y',
            'ñ' => 'n',
            c if c.is_alphanumeric() => c,
            _ => ' ',
        };
        out.push(base);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// How Parakeet may write "OK".
fn is_ok(word: &str) -> bool {
    matches!(word, "ok" | "okay" | "oke" | "okey" | "okie" | "hey")
}

/// How Parakeet may write "coucou", in one word. Said with a Brazilian
/// Portuguese accent it comes out as "cocku" (#813), with a Spanish accent as
/// "coco" (the Mac's spotter takes "coco" too), and in English often as
/// "cuckoo", "cocoa", or "koko"; the others are the close spellings of those
/// accents. Not "cool": "okay, cool" is too common to wake on, nor "gogo":
/// "okay, go go" is something people say.
fn is_coucou(word: &str) -> bool {
    matches!(
        word,
        "coucou"
            | "coucous"
            | "cuckoo"
            | "cucko"
            | "kuckoo"
            | "cukoo"
            | "kukoo"
            | "kookoo"
            | "cucu"
            | "kuku"
            | "koukou"
            | "cookoo"
            | "coocoo"
            | "coocou"
            | "cocou"
            | "couco"
            | "cucoo"
            | "kukuu"
            | "couscous"
            | "cocku"
            | "cocu"
            | "cuco"
            | "cuku"
            | "coku"
            | "kuko"
            | "coco"
            | "cocoa"
            | "koko"
    )
}

/// …or in two.
fn is_coucou_pair(a: &str, b: &str) -> bool {
    matches!(
        (a, b),
        ("cou", "cou")
            | ("coo", "coo")
            | ("ku", "ku")
            | ("cu", "cu")
            | ("koo", "koo")
            | ("cuck", "oo")
            | ("cuk", "oo")
            | ("co", "co")
            | ("ko", "ko")
            | ("co", "coa")
            | ("cou", "cu")
            | ("cu", "cou")
            | ("coo", "cu")
    )
}

fn token_spans(text: &str) -> Vec<(String, usize, usize)> {
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    for (idx, ch) in text.char_indices() {
        if ch.is_alphanumeric() {
            if start.is_none() {
                start = Some(idx);
            }
        } else if let Some(s) = start.take() {
            let norm = normalize(&text[s..idx]);
            if !norm.is_empty() {
                out.push((norm, s, idx));
            }
        }
    }
    if let Some(s) = start {
        let norm = normalize(&text[s..]);
        if !norm.is_empty() {
            out.push((norm, s, text.len()));
        }
    }
    out
}

fn rest_after(text: &str, mut end_byte: usize, tokens: &[(String, usize, usize)], next_idx: usize) -> String {
    // Skip an attached possessive `'s` after a matched wake word ("OK cuckoo's ...").
    if let Some((tok, s, e)) = tokens.get(next_idx) {
        if tok == "s" && matches!(text[end_byte..*s].trim(), "'" | "’") {
            end_byte = *e;
        }
    }
    text[end_byte..]
        .trim_start_matches([',', '.', '!', '?', ':', ';', '-', ' '])
        .trim()
        .to_string()
}

/// True when `text` begins with or contains an "ok"/"okay"/"hey" cue.
pub fn has_ok_prefix(text: &str) -> bool {
    let tokens = token_spans(text);
    tokens.iter().enumerate().any(|(i, (w, _, _))| {
        is_ok(w) || (w == "o" && tokens.get(i + 1).is_some_and(|(n, _, _)| n == "k"))
    })
}

/// When `text` holds the wake phrase, what was said after it (maybe nothing).
/// The words keep their case and punctuation, as Parakeet wrote them.
pub fn after_wake(text: &str) -> Option<String> {
    let tokens = token_spans(text);
    let mut i = 0;
    while i < tokens.len() {
        let word = tokens[i].0.as_str();
        let mut ok_next = None;
        if is_ok(word) {
            ok_next = Some(i + 1);
        } else if word == "o" && tokens.get(i + 1).is_some_and(|(n, _, _)| n == "k") {
            ok_next = Some(i + 2);
        }
        if let Some(j) = ok_next {
            if let Some((w, _, end_w)) = tokens.get(j) {
                if is_coucou(w) {
                    return Some(rest_after(text, *end_w, &tokens, j + 1));
                }
                if let Some((next, _, end_next)) = tokens.get(j + 1) {
                    if is_coucou_pair(w, next) {
                        return Some(rest_after(text, *end_next, &tokens, j + 2));
                    }
                }
            }
        }
        // "okcoucou" in one piece.
        if let Some(rest) = word.strip_prefix("okay").or_else(|| word.strip_prefix("ok")) {
            if is_coucou(rest) {
                return Some(rest_after(text, tokens[i].2, &tokens, i + 1));
            }
        }
        i += 1;
    }
    None
}

/// Speech or silence, 30 ms at a time, against a noise floor that follows the
/// room. A stretch of speech is handed out once followed by `hangover` frames
/// of silence, or when it gets too long.
pub struct Vad {
    floor: f32,
    in_speech: bool,
    speech_frames: usize,
    silent_frames: usize,
    frame: Vec<f32>,
    /// The current stretch, with a little audio from before it began.
    current: Vec<f32>,
    preroll: std::collections::VecDeque<f32>,
    /// Silence that ends a stretch, in frames.
    pub hangover: usize,
}

pub const FRAME: usize = 480; // 30 ms at 16 kHz
const PREROLL: usize = 16_000 * 65 / 100; // 650 ms so "OK" before "Coucou" is preserved
const MAX_SEGMENT: usize = 16_000 * 28; // Allows multi-sentence voice instructions up to 28 s

impl Default for Vad {
    fn default() -> Self {
        Self {
            floor: 0.0025,
            in_speech: false,
            speech_frames: 0,
            silent_frames: 0,
            frame: Vec::with_capacity(FRAME),
            current: Vec::new(),
            preroll: std::collections::VecDeque::with_capacity(PREROLL),
            hangover: 25,
        }
    }
}

impl Vad {
    pub fn in_speech(&self) -> bool {
        self.in_speech
    }

    /// Feeds 16 kHz samples; the stretches of speech that ended.
    pub fn feed(&mut self, samples: &[f32]) -> Vec<Vec<f32>> {
        let mut done = Vec::new();
        for &s in samples {
            self.frame.push(s);
            if self.frame.len() < FRAME {
                continue;
            }
            let rms = (self.frame.iter().map(|x| x * x).sum::<f32>() / FRAME as f32).sqrt();
            let speech = rms > (self.floor.min(0.015) * 2.4).max(0.0055);
            if !speech && !self.in_speech {
                self.floor = self.floor * 0.97 + rms * 0.03;
            }
            if self.in_speech {
                self.current.extend_from_slice(&self.frame);
                if speech {
                    self.silent_frames = 0;
                } else {
                    self.silent_frames += 1;
                }
                if self.silent_frames >= self.hangover || self.current.len() >= MAX_SEGMENT {
                    done.push(std::mem::take(&mut self.current));
                    self.in_speech = false;
                    self.speech_frames = 0;
                    self.silent_frames = 0;
                }
            } else if speech {
                self.speech_frames += 1;
                if self.speech_frames >= 2 {
                    self.in_speech = true;
                    self.current = self.preroll.drain(..).collect();
                    self.current.extend_from_slice(&self.frame);
                }
            } else {
                self.speech_frames = self.speech_frames.saturating_sub(1);
            }
            if !self.in_speech {
                for &x in &self.frame {
                    if self.preroll.len() == PREROLL {
                        self.preroll.pop_front();
                    }
                    self.preroll.push_back(x);
                }
            }
            self.frame.clear();
        }
        done
    }

    /// Forgets what is being heard (Coucou speaks, or dictation starts).
    pub fn reset(&mut self) {
        self.in_speech = false;
        self.speech_frames = 0;
        self.silent_frames = 0;
        self.current.clear();
        self.preroll.clear();
        self.frame.clear();
    }
}

/// Detects when a short wake tail sounds incomplete (trailing connector/verb without ending punctuation),
/// so desktop waits briefly for continuation rather than truncating multi-clause speech.
pub fn looks_incomplete_clause(tail: &str) -> bool {
    let trimmed = tail.trim();
    if trimmed.is_empty() {
        return true;
    }
    if trimmed.ends_with('?') || trimmed.ends_with('!') || trimmed.ends_with('.') {
        // Explicit sentence-ender still might be clause 1 if very short (< 3 words) and ending with comma earlier
        if crate::flow::text::word_count(trimmed) >= 4 {
            return false;
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.ends_with(',') {
        return true;
    }
    let last_word = lower
        .split(|c: char| !c.is_alphanumeric())
        .rfind(|w| !w.is_empty())
        .unwrap_or("");
    matches!(
        last_word,
        "and" | "then" | "or" | "to" | "for" | "with" | "into" | "on" | "in" | "at" | "from" | "open" | "search"
    )
}

/// "fr-FR" for a French answer, else None (the system's language).
pub fn speech_lang(text: &str) -> Option<&'static str> {
    let n = normalize(text);
    let words: Vec<&str> = n.split(' ').collect();
    let french = ["le", "la", "les", "est", "tu", "vous", "je", "un", "une", "des", "pour", "pas", "c", "et", "sur", "avec", "ton", "ta"];
    let count = words.iter().filter(|w| french.contains(w)).count();
    (count * 6 >= words.len().max(1) && count >= 1).then_some("fr-FR")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_wake_phrase_however_parakeet_writes_it() {
        assert_eq!(after_wake("OK Coucou, play some music.").as_deref(), Some("play some music."));
        assert_eq!(after_wake("Okay, coucou! Quelle heure est-il ?").as_deref(), Some("Quelle heure est-il ?"));
        assert_eq!(after_wake("O.K. Cuckoo what's the weather").as_deref(), Some("what's the weather"));
        assert_eq!(after_wake("ok cou cou ajoute Stripe").as_deref(), Some("ajoute Stripe"));
        assert_eq!(after_wake("OK Coucou.").as_deref(), Some(""));
        assert_eq!(after_wake("Hey coucou, ça va ?").as_deref(), Some("ça va ?"));
        // A Brazilian speaker's « OK Coucou », as Parakeet wrote it (#813).
        assert_eq!(after_wake("Okay, cocku.").as_deref(), Some(""));
        assert_eq!(after_wake("Ok, cocku, que horas são?").as_deref(), Some("que horas são?"));
        assert_eq!(after_wake("Okay, cuco.").as_deref(), Some(""));
        // "cool" stays out: it is what people say, not the wake phrase.
        assert_eq!(after_wake("Okay, cool."), None);
        assert_eq!(after_wake("Okay, cool cool."), None);
        // A Spanish speaker's « OK Coucou », as Parakeet wrote it.
        assert_eq!(after_wake("Okay, coco.").as_deref(), Some(""));
        assert_eq!(after_wake("Okay, Co Co, ¿qué hora es?").as_deref(), Some("¿qué hora es?"));
        // "go go" stays out, and another assistant's wake phrase never wakes Coucou.
        assert_eq!(after_wake("Okay, go go."), None);
        assert_eq!(after_wake("Okay, Google."), None);
        assert_eq!(after_wake("on a dit coucou à Paul"), None);
        assert_eq!(after_wake("ok let's go"), None);
        assert_eq!(normalize("Ça VA, Élodie ?"), "ca va elodie");
        // Hyphens, possessives, and common English/accented ASR variants of Coucou.
        assert_eq!(after_wake("Okay, cou-cou! Play music.").as_deref(), Some("Play music."));
        assert_eq!(after_wake("OK-Coucou open Chrome").as_deref(), Some("open Chrome"));
        assert_eq!(after_wake("OK cuckoo's what time is it").as_deref(), Some("what time is it"));
        assert_eq!(after_wake("Okay, cocoa, tell me the time.").as_deref(), Some("tell me the time."));
        assert_eq!(after_wake("OK koko.").as_deref(), Some(""));
    }

    #[test]
    fn vad_catches_quiet_conversational_speech() {
        let mut vad = Vad::default();
        let ambient = vec![0.001f32; 16_000];
        let quiet_speech: Vec<f32> = (0..6400).map(|i| (i as f32 * 0.1).sin() * 0.011).collect(); // ~0.0078 RMS
        assert!(vad.feed(&ambient).is_empty());
        assert!(vad.feed(&quiet_speech).is_empty());
        assert!(vad.in_speech());
        let done = vad.feed(&ambient);
        assert_eq!(done.len(), 1);
    }

    #[test]
    fn speech_is_cut_after_a_pause() {
        let mut vad = Vad::default();
        let silence = vec![0.0f32; 16_000];
        let tone: Vec<f32> = (0..16_000).map(|i| (i as f32 * 0.1).sin() * 0.3).collect();
        assert!(vad.feed(&silence).is_empty());
        assert!(vad.feed(&tone).is_empty());
        assert!(vad.in_speech());
        let out = vad.feed(&silence);
        assert_eq!(out.len(), 1);
        // The tone, a pre-roll before it and the hangover after it.
        assert!(out[0].len() > 16_000 && out[0].len() <= 16_000 + 25 * FRAME + PREROLL + 2 * FRAME);
        assert!(!vad.in_speech());
    }

    #[test]
    fn french_answers_are_spoken_in_french() {
        assert_eq!(speech_lang("C'est fait, j'ai ajouté Stripe pour toi."), Some("fr-FR"));
        assert_eq!(speech_lang("Done, Stripe is in the island."), None);
        assert!(looks_incomplete_clause("open Brave browser and"));
        assert!(looks_incomplete_clause("open YouTube,"));
        assert!(!looks_incomplete_clause("Open Visual Studio Code and run tests."));
    }
}
