
/// Only in this run: what a made-up GitHub hears from a worker that looks for its
/// engine at the wrong port, as in run 52921024880.
#[tokio::test(flavor = "multi_thread")]
async fn witness_a_worker_that_knocks_at_the_wrong_port() {
    let github = GitHub::new();
    let lost = worker(&github.address.replace("http://", "ws://"), "github");
    let heard = async {
        loop {
            if let Some(first) = github.asked.lock().unwrap().first() {
                return first.head.clone();
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    let head = tokio::time::timeout(SOON, heard).await.unwrap();
    println!("WITNESS: {head}");
    assert!(head.starts_with("get / http/1.1"), "{head}");
    assert!(head.contains("upgrade: websocket"), "{head}");
    assert!(!head.contains("authorization"), "{head}");
    drop(lost);
}
