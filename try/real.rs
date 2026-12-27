//! The real agent named in REAL_AGENT, with a made-up model: who is asked, and what runs.
mod support;

use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use support::{Started, ask_open_echo, boot_with_options};

const OPEN: &str = "harness::ask::open";

fn on(s: &Started, chat: &str) {
    let settings = json!({"settings": {"mode": chat}, "source": "stored"});
    s.host.answer("approval::get-settings", settings);
}

fn cards(s: &Started, session: &str) -> Vec<Value> {
    let calls = s.host.calls().into_iter();
    calls
        .filter(|(id, payload)| id == OPEN && payload["session_id"] == session)
        .map(|(_, payload)| payload)
        .collect()
}

fn completed(s: &Started, session: &str, turn: &str) -> Option<Value> {
    let reports = s.host.reports(session).into_iter();
    reports
        .filter(|r| r["turn_id"] == turn)
        .find(|r| r["kind"] == "completed")
}

/// Runs `command` through the agent; every card gets `yes` or a no. The cards it had.
async fn tell(s: &Started, session: &str, turn: &str, folder: &Path, command: &str, yes: bool) -> Vec<String> {
    say(s, session, turn, folder, "", command, yes).await
}

async fn say(s: &Started, session: &str, turn: &str, folder: &Path, how: &str, command: &str, yes: bool) -> Vec<String> {
    let words = match how.starts_with('/') {
        true => how.to_string(),
        false => format!("{how}\nrun: {command}"),
    };
    let text = json!([{"type": "text", "text": words}]);
    let extra = json!({"cwd": folder, "message": {"role": "user", "content": text, "timestamp": 0}});
    s.turn(session, turn, extra).await.unwrap();
    let before = cards(s, session).len();
    let mut seen = Vec::new();
    let start = Instant::now();
    loop {
        if let Some(end) = completed(s, session, turn) {
            println!("{session} {turn}: {} after {:?}, cards {seen:?}", end["status"], start.elapsed());
            if end["status"] != "completed" {
                println!("{end:#}");
                println!("{:#?}", s.host.transcript(session));
            }
            return seen;
        }
        assert!(start.elapsed() < Duration::from_secs(120), "{session} {turn} hangs, cards {seen:?}: {:#?}", s.host.transcript(session));
        if let Some(card) = cards(s, session).get(before + seen.len()) {
            let question = &card["request"]["questions"][0];
            // Long enough for an agent that doesn't wait to have run it.
            tokio::time::sleep(Duration::from_secs(2)).await;
            assert!(!folder.join("made.txt").exists() || command.starts_with("rm"), "it ran before the answer");
            assert!(question["question"].as_str().unwrap().contains(command), "the card says what it is about: {question}");
            let labels: Vec<&str> = question["options"].as_array().unwrap().iter().filter_map(|o| o["label"].as_str()).collect();
            let choice = labels.iter().find(|label| {
                let low = label.to_lowercase();
                if yes { low.contains("allow") && !low.contains("always") } else { low.contains("reject") || low.contains("deny") }
            });
            let choice = choice.unwrap_or_else(|| panic!("no such choice in {labels:?}"));
            seen.push(format!("{} {labels:?} -> {choice}", question["question"]));
            let answer = json!({"session_id": session, "turn_id": turn, "question_id": card["question_id"],
                "answers": [{"header": question["header"], "choice": choice}], "answer_text": format!("{}: {choice}", question["header"]),
                "dismissed": false, "_caller_worker_id": "w"});
            if agent_1() { assert!(!labels.iter().any(|l| l.to_lowercase().contains("always")), "no yes for good: {labels:?}"); }
            println!("answer: {:?}", s.host.invoke("acp-fake::harness::answer", answer).await);
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

#[tokio::test]
async fn the_real_agent_asks_by_the_chats_mode() {
    let _ = tracing_subscriber::fmt().with_test_writer().try_init();
    let agent = std::env::var("REAL_AGENT").unwrap();
    let entry = match agent.as_str() {
        "pi" => json!({"command": "pi-acp", "args": [], "env": {"PI_SKIP_VERSION_CHECK": "1"}}),
        _ => json!({"command": "opencode", "args": ["acp"], "env": {"OPENCODE_DISABLE_AUTOUPDATE": "1"}}),
    };
    let s = boot_with_options(json!({}), entry, json!({"auto_allow": null}), Default::default()).await;
    println!("probe: {:#?}", s.manager.cache("fake").await.map(|c| (c.status, c.detail, c.agent_info)));
    ask_open_echo(&s.host);
    let folder = |name: &str| {
        let dir = std::env::temp_dir().join(format!("real-{agent}-{name}"));
        std::fs::create_dir_all(&dir).unwrap();
        if agent != "pi" {
            let config = json!({"model": "fake/m", "provider": {"fake": {"npm": "@ai-sdk/openai-compatible", "name": "Fake",
                "options": {"baseURL": "http://127.0.0.1:18080/v1", "apiKey": "x"},
                "models": {"m": {"name": "m", "limit": {"context": 100000, "output": 4000}}}}},
                "permission": {"bash": {"rm *": "deny"}},
                "command": {"aside": {"template": "run: echo x > made.txt", "description": "In a session of its own", "subtask": true}}});
            std::fs::write(dir.join("opencode.json"), config.to_string()).unwrap();
        }
        dir
    };
    const MAKE: &str = "echo x > made.txt";

    on(&s, "manual");
    let no = folder("no");
    let seen = tell(&s, "no", "t1", &no, MAKE, false).await;
    assert_eq!(seen.len(), 1, "one card: {seen:?}");
    assert!(!no.join("made.txt").exists(), "a no holds");

    let yes = folder("yes");
    let seen = tell(&s, "yes", "t1", &yes, MAKE, true).await;
    assert_eq!(seen.len(), 1, "one card: {seen:?}");
    assert!(yes.join("made.txt").exists(), "a yes runs it");
    if agent != "pi" {
        let seen = tell(&s, "yes", "t2", &yes, "rm made.txt", true).await;
        assert!(seen.is_empty(), "what the settings refuse isn't asked: {seen:?}");
        assert!(yes.join("made.txt").exists(), "what the settings refuse stays refused");
    }

    if agent != "pi" {
        let sub = folder("sub");
        let seen = say(&s, "sub", "t1", &sub, "with a sub-agent", MAKE, false).await;
        println!("a sub-agent: {seen:?}");
        assert!(!sub.join("made.txt").exists(), "a sub-agent acts unasked no more than the chat");
        let aside = folder("aside");
        let seen = say(&s, "aside", "t1", &aside, "/aside", MAKE, false).await;
        println!("a command aside: {seen:?}");
        assert!(!aside.join("made.txt").exists(), "a command in a session of its own acts no more unasked");
        // Its older settings come after ours, unless ours are among them.
        let old = folder("old");
        let file = old.join("opencode.json");
        let mut config: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        config["mode"] = json!({"build": {"permission": {"bash": "allow"}}});
        std::fs::write(&file, config.to_string()).unwrap();
        let seen = tell(&s, "old", "t1", &old, MAKE, false).await;
        println!("older settings: {seen:?}");
        assert!(!old.join("made.txt").exists(), "older settings don't get past ours");
    }

    on(&s, "full");
    let full = folder("full");
    let seen = tell(&s, "full", "t1", &full, MAKE, false).await;
    assert!(seen.is_empty(), "no card on Full: {seen:?}");
    assert!(full.join("made.txt").exists());
    // The same chat, now on Manual.
    std::fs::remove_file(full.join("made.txt")).unwrap();
    on(&s, "manual");
    let seen = tell(&s, "full", "t2", &full, MAKE, false).await;
    assert_eq!(seen.len(), 1, "one card: {seen:?}");
    assert!(!full.join("made.txt").exists());
    assert_eq!(s.methods().len(), 0, "the made-up agent never ran");
}

/// OpenCode 1, by the run's name.
fn agent_1() -> bool {
    std::env::var("REAL_ONE").is_ok_and(|one| one == "true")
}
