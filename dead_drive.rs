//! Not for the repository: a real mount whose process is stopped.
use std::{
    path::Path,
    process::Command,
    sync::Arc,
    time::{Duration, Instant},
};

use ide::{config::ShellConfig, functions};
use serde_json::json;

fn signal(signal: &str) {
    let pid = std::env::var("DRIVE_PID").unwrap();
    assert!(
        Command::new("kill")
            .args([signal, &pid])
            .status()
            .unwrap()
            .success()
    );
    std::thread::sleep(Duration::from_secs(2));
}

async fn exec(
    cfg: &Arc<ShellConfig>,
    call: serde_json::Value,
) -> (Duration, Result<String, String>) {
    let asked = Instant::now();
    let iii = iii_sdk::IIIClient::new("ws://stub-not-connected:0");
    let call = serde_json::from_value(call).unwrap();
    // On a worker thread: without the fix it blocks the one it runs on.
    let call = tokio::spawn(functions::exec::handle(cfg.clone(), iii, call));
    let answer = match tokio::time::timeout(Duration::from_secs(15), call).await {
        Ok(answer) => answer
            .unwrap()
            .map(|out| out.stdout)
            .map_err(|e| format!("{e:?}")),
        Err(_) => Err("HANGS".into()),
    };
    println!("{:?} -> {answer:?}", asked.elapsed());
    (asked.elapsed(), answer)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 8)]
async fn a_dead_drive_holds_up_nobody() {
    let drive = std::env::var("DRIVE").unwrap();
    let ran = Path::new("/tmp/ran-late");
    let cfg = |dir: Option<&str>| {
        let mut c = ShellConfig {
            working_dir: dir.map(Into::into),
            ..Default::default()
        };
        c.fs.allow_unjailed = true;
        c.compile_denylist().unwrap();
        Arc::new(c)
    };
    let (there, lives_there) = (cfg(None), cfg(Some(&drive)));
    let echo = || json!({ "command": "echo", "args": ["hi"], "cwd": drive, "timeout_ms": 500 });
    assert_eq!(exec(&there, echo()).await.1, Ok("hi\n".into()));

    signal("-STOP");
    println!("the folder is looked at");
    let (took, answer) = exec(&there, echo()).await;
    let looked = (took < Duration::from_secs(5), answer.unwrap_err());
    println!("the command is started (no look before)");
    let touch = json!({ "command": "touch", "args": [ran], "timeout_ms": 500 });
    let (took, answer) = exec(&lives_there, touch).await;
    let started = (took < Duration::from_secs(5), answer.unwrap_err());
    println!("in the background");
    let asked = Instant::now();
    let iii = iii_sdk::IIIClient::new("ws://stub-not-connected:0");
    let bg = serde_json::from_value(json!({ "command": "touch", "args": [ran] })).unwrap();
    let bg = tokio::spawn(functions::exec_bg::handle(lives_there.clone(), iii, bg));
    let bg = tokio::time::timeout(Duration::from_secs(25), bg).await;
    let background = (asked.elapsed() < Duration::from_secs(20), format!("{bg:?}"));
    println!("{background:?}");
    tokio::time::sleep(Duration::from_secs(21)).await;
    println!("again, more than 30 s after the first");
    let again = exec(&there, echo()).await;
    println!("another folder");
    let other = exec(
        &there,
        json!({ "command": "echo", "args": ["hi"], "cwd": "/tmp" }),
    )
    .await;

    signal("-CONT");
    println!("the drive is back");
    let back = exec(&there, echo()).await.1;

    assert!(looked.0 && looked.1.contains("no answer for"), "{looked:?}");
    assert!(
        started.0 && started.1.contains("no answer for"),
        "{started:?}"
    );
    assert!(
        background.0 && background.1.contains("no answer for"),
        "{background:?}"
    );
    assert!(
        again.0 < Duration::from_millis(300) && again.1.is_err(),
        "{again:?}"
    );
    assert_eq!(other.1, Ok("hi\n".into()));
    assert_eq!(back, Ok("hi\n".into()));
    assert!(
        !ran.exists(),
        "a command nobody waits for ran when the drive was back"
    );
}
