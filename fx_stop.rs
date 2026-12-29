// A real fx sub-agent in a temporary folder. The only model is on loopback.
#![cfg(all(feature = "test-fixtures", unix))]
mod support;

use acp_client::runtime::SESSION_SCOPE;
use serde_json::{Value, json};
use std::time::Duration;
use support::boot_with_options;
use tokio::time::{Instant, sleep};

fn message(text: &str) -> Value {
    json!({"message": {"role":"user", "content":[{"type":"text","text":text}], "timestamp":0}})
}

#[tokio::test]
async fn stop_ends_the_writes_and_the_follow_up_keeps_the_session() {
    let entry = json!({"command":"fx","args":["acp"]});
    let s = boot_with_options(
        json!({}),
        entry,
        json!({"auto_allow":true}),
        Default::default(),
    )
    .await;
    let path = s.folder.path().join("ticks");
    let ticks = || {
        std::fs::read_to_string(&path)
            .unwrap_or_default()
            .lines()
            .count()
    };
    let session =
        || s.host.state_value(SESSION_SCOPE, "s1").unwrap_or_default()["acp_session_id"].clone();
    let transcript = || serde_json::to_string(&s.host.transcript("s1")).unwrap();
    let deadline = Instant::now() + Duration::from_secs(35);
    s.turn("s1", "t1", message("delegate-ticking-32"))
        .await
        .unwrap();
    while ticks() < 3 {
        let reports = s.host.reports("s1");
        assert!(
            !reports.iter().any(|r| r["kind"] == "completed") && Instant::now() < deadline,
            "no active writer: {reports:?} {}",
            transcript()
        );
        sleep(Duration::from_millis(100)).await;
    }
    println!("Before Stop: {} ticks", ticks());
    let payload = json!({"session_id":"s1", "turn_id":"t1", "_caller_worker_id":"w"});
    let stopped = s
        .host
        .invoke("acp-fake::harness::cancel", payload)
        .await
        .unwrap();
    assert_eq!(stopped["cancelling"], true);
    let end = s.completed("s1", "t1").await;
    assert_eq!(end["status"], "cancelled", "{end}");
    let id = session();
    assert!(id.is_string());
    let at_stop = ticks();
    sleep(Duration::from_secs(4)).await;
    println!("At Stop: {at_stop} ticks, four seconds later: {}", ticks());
    assert_eq!(ticks(), at_stop);
    s.turn("s1", "t2", message("continue-32")).await.unwrap();
    let end = s.completed("s1", "t2").await;
    assert_eq!(end["status"], "completed", "{end} {}", transcript());
    assert_eq!(session(), id);
    let chat = transcript();
    assert!(
        !chat.contains("no_resume") && chat.contains("history-retained-32"),
        "{chat}"
    );
    assert_eq!(ticks(), at_stop);
    println!("Same fx session {id} after Stop, earlier message retained, writes stayed stopped.");
}
