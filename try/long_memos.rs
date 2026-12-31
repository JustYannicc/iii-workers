//! For a proof run only: how long memos take, from the file to the text.
use std::time::Instant;
use voice::config::{SttBackend, WorkerConfig};
use voice::{engine::Engine, models, sound_file};

#[tokio::test(flavor = "multi_thread")]
async fn times() {
    let model = std::env::var("MEMO_MODEL").unwrap();
    let mut cfg = WorkerConfig {
        models_dir: std::env::temp_dir().join("memo-models").to_string_lossy().into_owned(),
        ..WorkerConfig::default()
    };
    let mut wanted = vec![model.clone()];
    if model.starts_with("whisper") {
        cfg.stt.backend = SttBackend::WhisperCpp;
        cfg.stt.live_words = false;
        cfg.stt.whisper_cpp.model = model.clone();
        cfg.stt.whisper_cpp.timeout_secs = 7_200;
    } else {
        wanted.push(cfg.stt.model.clone());
        cfg.stt.final_model = model.clone();
    }
    for id in wanted {
        let spec = models::find(&id).expect("a known model");
        models::download(spec, &cfg.models_path(), None).await.expect("downloads");
    }
    let engine = Engine::new();
    let peak = || {
        let status = std::fs::read_to_string("/proc/self/status").unwrap();
        status.lines().find(|l| l.starts_with("VmHWM")).unwrap_or_default().replace("VmHWM:", "")
    };
    for path in std::env::var("MEMO_FILES").unwrap().split(' ') {
        let bytes = std::fs::read(path).unwrap();
        let size = bytes.len();
        let start = Instant::now();
        let heard = tokio::task::spawn_blocking(move || sound_file::decode(bytes)).await.unwrap().expect(path);
        let (read, secs) = (start.elapsed().as_secs_f32(), heard.duration_secs);
        let start = Instant::now();
        let (text, _, by) = engine.transcribe(&cfg, heard.samples, Some("en")).await.expect(path);
        let words = text.text.split_whitespace().count();
        eprintln!(
            "MEMO {path} {:.1} MB, {:.1} min: read {read:.1} s, {by} {:.1} s, {words} words, {} tries, peak{}",
            size as f32 / 1e6, secs / 60.0, start.elapsed().as_secs_f32(),
            text.text.to_lowercase().matches("tries").count(), peak()
        );
    }
}
