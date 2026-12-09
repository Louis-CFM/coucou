// Speech to text on this computer: NVIDIA's Parakeet (25 languages) or
// OpenAI's Whisper (99 languages) through sherpa-onnx, and
// the small models that tell the voices of a call apart. The Mac runs Parakeet
// through FluidAudio (ParakeetEngine.swift).
//
// Nothing is downloaded until the user clicks Download in Coucou → Settings.
// The files come from Hugging Face at a pinned revision, are checked against
// their SHA-256 and kept in %LOCALAPPDATA%\Coucou\Models (Windows) or
// ~/.local/share/coucou/Models (Linux). From then on everything runs offline.

pub mod audio;

use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sherpa_onnx::{
    OfflineRecognizer, OfflineRecognizerConfig, OfflineSpeakerDiarization, OfflineSpeakerDiarizationConfig,
    OfflineTransducerModelConfig, OfflineWhisperModelConfig,
};
use tauri::{AppHandle, Emitter};

use crate::notes::builder::{TimedWord, Turn};

/// Every model works on 16 kHz mono.
pub const SAMPLE_RATE: u32 = 16_000;

struct ModelFile {
    name: &'static str,
    url: &'static str,
    size: u64,
    sha256: &'static str,
}

/// A set of files downloaded together.
pub struct ModelSet {
    pub id: &'static str,
    files: &'static [ModelFile],
}

impl ModelSet {
    pub fn dir(&self) -> PathBuf {
        models_dir().join(self.id)
    }

    fn path(&self, name: &str) -> String {
        self.dir().join(name).to_string_lossy().to_string()
    }

    pub fn total_size(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }

    /// Every file is there with its size (the hash was checked when it came in).
    pub fn is_present(&self) -> bool {
        self.files.iter().all(|f| std::fs::metadata(self.dir().join(f.name)).map(|m| m.len() == f.size).unwrap_or(false))
    }
}

/// Parakeet TDT 0.6B v3, int8: the dictation and the calls' words (about 670 MB).
pub static PARAKEET: ModelSet = ModelSet {
    id: "parakeet-tdt-0.6b-v3-int8",
    files: &[
        ModelFile {
            name: "encoder.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78/encoder.int8.onnx",
            size: 652_184_281,
            sha256: "acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247",
        },
        ModelFile {
            name: "decoder.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78/decoder.int8.onnx",
            size: 11_845_275,
            sha256: "179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e",
        },
        ModelFile {
            name: "joiner.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78/joiner.int8.onnx",
            size: 6_355_277,
            sha256: "3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3",
        },
        ModelFile {
            name: "tokens.txt",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78/tokens.txt",
            size: 93_939,
            sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
        },
    ],
};

/// Whisper Large v3 Turbo, int8: 99 languages, fast on CPU (about 1 GB).
pub static WHISPER_TURBO: ModelSet = ModelSet {
    id: "whisper-large-v3-turbo-int8",
    files: &[
        ModelFile {
            name: "encoder.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo/resolve/2ca6ff69fc878651b770880507669577ac41c2ff/turbo-encoder.int8.onnx",
            size: 674_716_297,
            sha256: "b02dcdf54f348741e93fe732b67d933c8dcb6735655f710640143081db38878b",
        },
        ModelFile {
            name: "decoder.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo/resolve/2ca6ff69fc878651b770880507669577ac41c2ff/turbo-decoder.int8.onnx",
            size: 361_080_764,
            sha256: "20accd02388482eb3a46bd615631adfdc85e1eb2c7db9ea3f02a40ffe6b81547",
        },
        ModelFile {
            name: "tokens.txt",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo/resolve/2ca6ff69fc878651b770880507669577ac41c2ff/turbo-tokens.txt",
            size: 816_730,
            sha256: "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126",
        },
    ],
};

/// Whisper Large v3, int8: 99 languages, highest accuracy (about 1.77 GB).
pub static WHISPER_LARGE_V3: ModelSet = ModelSet {
    id: "whisper-large-v3-int8",
    files: &[
        ModelFile {
            name: "encoder.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-large-v3/resolve/2a6507094dd6020d939d78e3f1834a1d06267fca/large-v3-encoder.int8.onnx",
            size: 766_671_985,
            sha256: "d531cf17248acc43e8c09b472a0877055e770877857a5332fc1304b36534ec85",
        },
        ModelFile {
            name: "decoder.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-large-v3/resolve/2a6507094dd6020d939d78e3f1834a1d06267fca/large-v3-decoder.int8.onnx",
            size: 1_008_265_203,
            sha256: "ebc6bfd88e162a46cb3edee8a7e727e1dcbc65cabecb19e2573695e4d495e1af",
        },
        ModelFile {
            name: "tokens.txt",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-large-v3/resolve/2a6507094dd6020d939d78e3f1834a1d06267fca/large-v3-tokens.txt",
            size: 816_730,
            sha256: "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126",
        },
    ],
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum SpeechModel {
    #[default]
    Parakeet,
    WhisperTurbo,
    WhisperLargeV3,
}

impl SpeechModel {
    pub fn model_set(self) -> &'static ModelSet {
        match self {
            Self::Parakeet => &PARAKEET,
            Self::WhisperTurbo => &WHISPER_TURBO,
            Self::WhisperLargeV3 => &WHISPER_LARGE_V3,
        }
    }

    pub fn is_whisper(self) -> bool {
        !matches!(self, Self::Parakeet)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SpeechConfig {
    model: SpeechModel,
    language: String,
}

fn active_config() -> &'static Mutex<SpeechConfig> {
    static C: OnceLock<Mutex<SpeechConfig>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(SpeechConfig { model: SpeechModel::Parakeet, language: String::new() }))
}

fn current_config() -> SpeechConfig {
    active_config().lock().unwrap().clone()
}

/// Sets the active speech model and language, unloading any previously loaded
/// recognizer if the configuration changed. Returns `true` if anything changed.
pub fn configure(model: SpeechModel, language: &str) -> bool {
    let lang = language.trim().to_lowercase();
    let changed = {
        let mut cfg = active_config().lock().unwrap();
        let changed = cfg.model != model || cfg.language != lang;
        cfg.model = model;
        cfg.language = lang;
        changed
    };
    if changed {
        unload();
    }
    changed
}

/// Applies a new speech model/language and notifies the UI.
pub fn apply_config(app: &AppHandle, model: SpeechModel, language: &str) {
    let prev_model = current_config().model;
    if configure(model, language) {
        if prev_model != model {
            downloads().lock().unwrap().error = None;
        }
        emit_status(app);
    }
}

/// pyannote's segmentation and a speaker embedding model: who speaks when, in a
/// call (about 30 MB).
pub static DIARIZER: ModelSet = ModelSet {
    id: "diarizer",
    files: &[
        ModelFile {
            name: "segmentation.int8.onnx",
            url: "https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/9403a6902bb58e3d5ae8c7e77c3422de279db2e0/model.int8.onnx",
            size: 1_540_506,
            sha256: "d582f4b4c6b48205de7e0643c57df0df5615a3c176189be3fc461e9d18827b5d",
        },
        ModelFile {
            name: "embedding.onnx",
            url: "https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/0743f301363dec56491a490f6d6cbc9d67f9a3bf/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
            size: 28_281_164,
            sha256: "aa3cfc16963a10586a9393f5035d6d6b57e98d358b347f80c2a30bf4f00ceba2",
        },
    ],
};

pub fn models_dir() -> PathBuf {
    crate::settings::local_dir().join("Models")
}

// ── Download state ────────────────────────────────────────────────────────────

/// What the Settings page shows about the models.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum ModelState {
    Missing,
    Downloading { fraction: f64 },
    Ready,
    Failed { error: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsStatus {
    pub parakeet: ModelState,
    pub model: SpeechModel,
    /// Size of the whole download in MB, both sets.
    pub download_mb: u64,
}

struct Downloads {
    running: bool,
    model: Option<SpeechModel>,
    fraction: f64,
    error: Option<String>,
}

fn downloads() -> &'static Mutex<Downloads> {
    static D: OnceLock<Mutex<Downloads>> = OnceLock::new();
    D.get_or_init(|| Mutex::new(Downloads { running: false, model: None, fraction: 0.0, error: None }))
}

/// Both sets count as one download: dictation and the Notetaker are ready together.
pub fn status() -> ModelsStatus {
    let model = current_config().model;
    let set = model.model_set();
    let d = downloads().lock().unwrap();
    let parakeet = if d.running && d.model == Some(model) {
        ModelState::Downloading { fraction: d.fraction }
    } else if set.is_present() && DIARIZER.is_present() {
        ModelState::Ready
    } else if let Some(error) = &d.error {
        ModelState::Failed { error: error.clone() }
    } else {
        ModelState::Missing
    };
    ModelsStatus { parakeet, model, download_mb: (set.total_size() + DIARIZER.total_size()) / 1_000_000 }
}

pub fn is_ready() -> bool {
    current_config().model.model_set().is_present()
}

fn emit_status(app: &AppHandle) {
    let _ = app.emit("speech-models", status());
    crate::voice::sync(app);
}

/// Downloads what is missing, with the progress in `speech-models` events.
pub fn download(app: AppHandle) {
    let model = current_config().model;
    {
        let mut d = downloads().lock().unwrap();
        if d.running {
            return;
        }
        d.running = true;
        d.model = Some(model);
        d.fraction = 0.0;
        d.error = None;
    }
    emit_status(&app);
    tauri::async_runtime::spawn(async move {
        let result = download_all(&app, model).await;
        {
            let mut d = downloads().lock().unwrap();
            d.running = false;
            d.model = None;
            if let Err(err) = &result {
                d.error = Some(err.clone());
            }
        }
        match result {
            Ok(()) => {
                crate::log::line("speech models downloaded");
                preload();
            }
            Err(err) => crate::log::line(format!("speech models download failed: {err}")),
        }
        emit_status(&app);
    });
}

async fn download_all(app: &AppHandle, model: SpeechModel) -> Result<(), String> {
    let set = model.model_set();
    let total = set.total_size() + DIARIZER.total_size();
    let mut done: u64 = 0;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .user_agent(concat!("Coucou/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())?;
    let mut last_emit = Instant::now();
    for set in [set, &DIARIZER] {
        let dir = set.dir();
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        for file in set.files {
            let path = dir.join(file.name);
            if std::fs::metadata(&path).map(|m| m.len() == file.size).unwrap_or(false) {
                done += file.size;
                continue;
            }
            let part = dir.join(format!("{}.part", file.name));
            let mut response = client.get(file.url).send().await.map_err(|e| e.to_string())?;
            if !response.status().is_success() {
                return Err(format!("{} — HTTP {}", file.name, response.status().as_u16()));
            }
            let mut out = std::fs::File::create(&part).map_err(|e| e.to_string())?;
            let mut hash = ring::digest::Context::new(&ring::digest::SHA256);
            let mut got: u64 = 0;
            while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
                out.write_all(&chunk).map_err(|e| e.to_string())?;
                hash.update(&chunk);
                got += chunk.len() as u64;
                if got > file.size {
                    break;
                }
                if last_emit.elapsed() > Duration::from_millis(250) {
                    last_emit = Instant::now();
                    downloads().lock().unwrap().fraction = (done + got) as f64 / total as f64;
                    emit_status(app);
                }
            }
            out.flush().map_err(|e| e.to_string())?;
            drop(out);
            let digest = hash.finish();
            let hex: String = digest.as_ref().iter().map(|b| format!("{b:02x}")).collect();
            if got != file.size || hex != file.sha256 {
                let _ = std::fs::remove_file(&part);
                return Err(format!("{}: the file that came in is not the expected one", file.name));
            }
            std::fs::rename(&part, &path).map_err(|e| e.to_string())?;
            done += file.size;
        }
    }
    Ok(())
}

/// Deletes the models (Settings → Remove the models).
pub fn remove(app: &AppHandle) {
    unload();
    for set in [&PARAKEET, &WHISPER_TURBO, &WHISPER_LARGE_V3, &DIARIZER] {
        let _ = std::fs::remove_dir_all(set.dir());
    }
    downloads().lock().unwrap().error = None;
    emit_status(app);
}

// ── Recognition ───────────────────────────────────────────────────────────────

fn recognizer_slot() -> &'static Mutex<Option<Arc<OfflineRecognizer>>> {
    static R: OnceLock<Mutex<Option<Arc<OfflineRecognizer>>>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(None))
}

/// Serialises loading: two callers never load the 650 MB model twice.
fn load_lock() -> &'static Mutex<()> {
    static L: OnceLock<Mutex<()>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(()))
}

fn threads() -> i32 {
    std::thread::available_parallelism().map(|n| n.get().clamp(1, 4) as i32).unwrap_or(2)
}

/// The loaded recognizer, loading it on first use (about 2 s).
pub fn recognizer() -> Option<Arc<OfflineRecognizer>> {
    if let Some(r) = recognizer_slot().lock().unwrap().clone() {
        return Some(r);
    }
    let cfg = current_config();
    let set = cfg.model.model_set();
    if !set.is_present() {
        return None;
    }
    let _guard = load_lock().lock().unwrap();
    if let Some(r) = recognizer_slot().lock().unwrap().clone() {
        return Some(r);
    }
    let mut config = OfflineRecognizerConfig::default();
    if cfg.model.is_whisper() {
        config.model_config.whisper = OfflineWhisperModelConfig {
            encoder: Some(set.path("encoder.int8.onnx")),
            decoder: Some(set.path("decoder.int8.onnx")),
            language: (!cfg.language.is_empty()).then(|| cfg.language.clone()),
            task: Some("transcribe".into()),
            ..Default::default()
        };
        config.model_config.tokens = Some(set.path("tokens.txt"));
        config.model_config.model_type = Some("whisper".into());
    } else {
        config.model_config.transducer = OfflineTransducerModelConfig {
            encoder: Some(set.path("encoder.int8.onnx")),
            decoder: Some(set.path("decoder.int8.onnx")),
            joiner: Some(set.path("joiner.int8.onnx")),
        };
        config.model_config.tokens = Some(set.path("tokens.txt"));
        config.model_config.model_type = Some("nemo_transducer".into());
    }
    config.model_config.num_threads = threads();
    let started = Instant::now();
    let r = OfflineRecognizer::create(&config).map(Arc::new);
    match &r {
        Some(_) => crate::log::line(format!("{} loaded in {:?}", set.id, started.elapsed())),
        None => crate::log::line(format!("{} could not be loaded", set.id)),
    }
    *recognizer_slot().lock().unwrap() = r.clone();
    r
}

/// Loads the model in the background, so the first dictation is not slowed down.
pub fn preload() {
    if !is_ready() || recognizer_slot().lock().unwrap().is_some() {
        return;
    }
    std::thread::spawn(|| {
        let _ = recognizer();
    });
}

/// Frees the model's memory (dictation turned off, models removed).
pub fn unload() {
    *recognizer_slot().lock().unwrap() = None;
}

/// What was said, and each word with its place in the audio.
#[derive(Debug, Clone, Default)]
pub struct Transcript {
    pub text: String,
    pub words: Vec<TimedWord>,
}

/// Longest stretch given to the model at once. Longer audio is cut where it is
/// quietest, near this length.
const MAX_CHUNK_SECONDS: f64 = 28.0;

/// Silence given to the model before and after each stretch, in samples.
///
/// A dictation starts the moment the key goes down: the microphone opens with
/// a little click and the first word is already under way. Parakeet, which
/// guesses the language by itself, then often starts in English and keeps
/// going ("Okay, that marche plutôt bien. Moi, le truc is that…"). Half a
/// second of silence first, as a call always has, and it hears the language
/// that is spoken (tests: `a_sudden_start_keeps_its_language`).
const LEAD_SILENCE: usize = SAMPLE_RATE as usize / 2;
const TAIL_SILENCE: usize = SAMPLE_RATE as usize * 3 / 10;

/// `chunk` between the silences the model is given it with.
pub fn padded(chunk: &[f32]) -> Vec<f32> {
    let mut out = Vec::with_capacity(LEAD_SILENCE + chunk.len() + TAIL_SILENCE);
    out.resize(LEAD_SILENCE, 0.0);
    out.extend_from_slice(chunk);
    out.resize(out.len() + TAIL_SILENCE, 0.0);
    out
}

/// Transcribes 16 kHz mono audio.
pub fn transcribe(samples: &[f32]) -> Option<Transcript> {
    let rec = recognizer()?;
    let mut out = Transcript::default();
    for (offset, chunk) in audio::split_for_model(samples, SAMPLE_RATE, MAX_CHUNK_SECONDS) {
        if chunk.len() < (SAMPLE_RATE as usize) / 4 {
            continue;
        }
        let stream = rec.create_stream();
        let audio = padded(chunk);
        stream.accept_waveform(SAMPLE_RATE as i32, &audio);
        rec.decode(&stream);
        let Some(result) = stream.get_result() else { continue };
        let text = result.text.trim();
        let from = offset as f64 / SAMPLE_RATE as f64;
        let timestamps = result.timestamps.as_deref().unwrap_or(&[]);
        let mut words = if timestamps.is_empty() {
            words_from_text(text, from, chunk.len() as f64 / SAMPLE_RATE as f64)
        } else {
            // The words' times count from the start of the silence: take it off.
            let start = (offset as f64 - LEAD_SILENCE as f64) / SAMPLE_RATE as f64;
            words_from_tokens(&result.tokens, timestamps, start, audio.len() as f64 / SAMPLE_RATE as f64)
        };
        // A word the model places a hair into the silence starts with the audio.
        for w in &mut words {
            w.start = w.start.max(from);
            w.end = w.end.max(w.start);
        }
        if !text.is_empty() {
            if !out.text.is_empty() {
                out.text.push(' ');
            }
            out.text.push_str(text);
        }
        out.words.extend(words);
    }
    Some(out)
}

/// Fallback when a model (such as Whisper) does not emit per-token timestamps:
/// spaces the words evenly across the chunk so the Notetaker can still align turns.
pub fn words_from_text(text: &str, offset: f64, length: f64) -> Vec<TimedWord> {
    let parts: Vec<&str> = text.split_whitespace().collect();
    if parts.is_empty() {
        return Vec::new();
    }
    let step = length.max(0.1) / parts.len() as f64;
    parts
        .into_iter()
        .enumerate()
        .map(|(i, w)| {
            let start = offset + i as f64 * step;
            let end = offset + (i + 1) as f64 * step;
            TimedWord { text: w.to_string(), start, end }
        })
        .collect()
}

/// Parakeet's tokens (" Ne", " vous", " dem", "ande", "z") → words with times.
/// A token starting with a space starts a word; a word ends where the next
/// token begins (or a moment after its last token, for the last word).
pub fn words_from_tokens(tokens: &[String], timestamps: &[f32], offset: f64, length: f64) -> Vec<TimedWord> {
    let mut out: Vec<TimedWord> = Vec::new();
    for (i, token) in tokens.iter().enumerate() {
        let at = offset + timestamps.get(i).copied().unwrap_or(0.0) as f64;
        let starts_word = token.starts_with(' ') || token.starts_with('▁') || out.is_empty();
        let piece = token.trim_start_matches([' ', '▁']);
        if starts_word {
            if let Some(last) = out.last_mut() {
                last.end = last.end.max(at);
            }
            if piece.is_empty() {
                continue;
            }
            out.push(TimedWord { text: piece.to_string(), start: at, end: at + 0.08 });
        } else if let Some(last) = out.last_mut() {
            last.text.push_str(piece);
            last.end = at + 0.08;
        }
    }
    if let Some(last) = out.last_mut() {
        last.end = (last.end + 0.25).min(offset + length).max(last.start);
    }
    out.retain(|w| !w.text.is_empty());
    out
}

// ── Who speaks when ───────────────────────────────────────────────────────────

/// The voices of a recording, as turns "0", "1"… Empty when it can't tell.
pub fn diarize(samples: &[f32]) -> Vec<Turn> {
    if !DIARIZER.is_present() || samples.len() < SAMPLE_RATE as usize * 2 {
        return Vec::new();
    }
    let mut config = OfflineSpeakerDiarizationConfig::default();
    config.segmentation.pyannote.model = Some(DIARIZER.path("segmentation.int8.onnx"));
    config.segmentation.num_threads = threads();
    config.embedding.model = Some(DIARIZER.path("embedding.onnx"));
    config.embedding.num_threads = threads();
    config.clustering.num_clusters = -1;
    // Higher than the default 0.5: a voice is not split in two over a call.
    config.clustering.threshold = 0.7;
    let Some(d) = OfflineSpeakerDiarization::create(&config) else {
        crate::log::line("diarizer could not be loaded");
        return Vec::new();
    };
    let Some(result) = d.process(samples) else { return Vec::new() };
    result
        .sort_by_start_time()
        .into_iter()
        .map(|s| Turn { speaker: s.speaker.to_string(), start: s.start as f64, end: s.end as f64 })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn toks(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn tokens_make_words_with_their_times() {
        let words = words_from_tokens(
            &toks(&[" Ne", " vous", " dem", "ande", "z", " pas", "."]),
            &[0.0, 0.16, 0.32, 0.4, 0.56, 0.72, 0.8],
            10.0,
            2.0,
        );
        let texts: Vec<&str> = words.iter().map(|w| w.text.as_str()).collect();
        assert_eq!(texts, ["Ne", "vous", "demandez", "pas."]);
        assert!((words[2].start - 10.32).abs() < 1e-6);
        assert!(words[2].end >= 10.72 - 1e-9);
        assert!(words[3].end <= 12.0);
    }

    #[test]
    fn the_downloads_add_up() {
        assert_eq!(PARAKEET.total_size(), 652_184_281 + 11_845_275 + 6_355_277 + 93_939);
        assert_eq!(WHISPER_TURBO.total_size(), 674_716_297 + 361_080_764 + 816_730);
        assert_eq!(WHISPER_LARGE_V3.total_size(), 766_671_985 + 1_008_265_203 + 816_730);
        assert!(DIARIZER.total_size() < 40_000_000);
        for set in [&PARAKEET, &WHISPER_TURBO, &WHISPER_LARGE_V3, &DIARIZER] {
            for f in set.files {
                assert_eq!(f.sha256.len(), 64, "{}", f.name);
                assert!(f.url.starts_with("https://huggingface.co/"), "{}", f.name);
            }
        }
    }

    #[test]
    fn text_fallback_makes_evenly_spaced_words() {
        let words = words_from_text("Merhaba dünya nasılsın", 10.0, 3.0);
        let texts: Vec<&str> = words.iter().map(|w| w.text.as_str()).collect();
        assert_eq!(texts, ["Merhaba", "dünya", "nasılsın"]);
        assert!((words[0].start - 10.0).abs() < 1e-9);
        assert!((words[1].start - 11.0).abs() < 1e-9);
        assert!((words[2].end - 13.0).abs() < 1e-9);
        assert!(words_from_text("   ", 0.0, 1.0).is_empty());
    }
}

/// With the models downloaded: `COUCOU_TEST_WAV=… cargo test -- --ignored speech`.
#[cfg(test)]
mod with_models {
    #[test]
    fn the_model_hears_silence_around_the_words() {
        let chunk = vec![0.5f32; 1000];
        let audio = super::padded(&chunk);
        assert_eq!(audio.len(), super::LEAD_SILENCE + 1000 + super::TAIL_SILENCE);
        assert!(audio[..super::LEAD_SILENCE].iter().all(|&s| s == 0.0));
        assert_eq!(&audio[super::LEAD_SILENCE..super::LEAD_SILENCE + 1000], &chunk[..]);
        assert!(audio[super::LEAD_SILENCE + 1000..].iter().all(|&s| s == 0.0));
    }

    /// A dictation that starts with the microphone's click and the first word
    /// already under way (a French one, from `COUCOU_SUDDEN_WAV`, 16 kHz):
    /// Parakeet used to write half of it in English.
    /// `cargo test -p coucou --lib a_sudden_start -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn a_sudden_start_keeps_its_language() {
        let path = std::env::var("COUCOU_SUDDEN_WAV").expect("COUCOU_SUDDEN_WAV");
        let samples = super::audio::read_wav(std::path::Path::new(&path)).unwrap();
        let t = super::transcribe(&samples).expect("models");
        println!("{}", t.text);
        let english = ["that", "is", "for", "it", "when", "the"];
        let words: Vec<String> = t.text.split(|c: char| !c.is_alphabetic()).map(str::to_lowercase).collect();
        assert!(!words.iter().any(|w| english.contains(&w.as_str())), "{}", t.text);
        assert!(t.words.first().is_some_and(|w| w.start >= 0.0));
    }

    #[test]
    #[ignore]
    fn transcribes_a_recording() {
        let path = std::env::var("COUCOU_TEST_WAV").expect("COUCOU_TEST_WAV");
        let bytes = std::fs::read(&path).unwrap();
        let rate = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
        let pcm: Vec<f32> = bytes[44..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
        let mut r = super::audio::Resampler::new(rate);
        let mut samples = Vec::new();
        r.process(&pcm, &mut samples);
        let t = super::transcribe(&samples).expect("models");
        println!("{}\n{:?}", t.text, t.words.iter().map(|w| (&w.text, (w.start * 100.0).round() / 100.0)).collect::<Vec<_>>());
        assert!(!t.text.is_empty());
        let turns = super::diarize(&samples);
        println!("{turns:?}");
    }
}
