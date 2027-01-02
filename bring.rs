//! Calls the real `shell::worktree::packages` code once and prints how long it took.
use std::{sync::Arc, time::Instant};
#[tokio::test]
async fn bring() {
    let mut cfg = ide::config::ShellConfig::default();
    cfg.fs.allow_unjailed = true;
    let path = std::env::var("WORKTREE").unwrap();
    let start = Instant::now();
    let answer = ide::worktree::packages(ide::worktree::PackagesRequest { path }, Arc::new(cfg))
        .await
        .unwrap();
    println!("SECONDS {:.2}", start.elapsed().as_secs_f64());
    assert!(answer.ready && answer.copied > 0, "{answer:?}");
}
