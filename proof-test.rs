
/// PROOF ONLY: nobody asks `ready()` before the one fire has arrived.
#[tokio::test]
async fn proof_ready_after_the_one_fire_says_max_fires() {
    let Some(engine) = engine_or_skip().await else {
        return;
    };
    let (state, runs) = fake_state(&engine.url).await;
    let (host, _deps) = workflow_host(&engine.url);
    let observer = Arc::new(register_worker(&engine.url, named("workflow-test-observer")));
    wait_registered(&observer, ON_RUN_COMPLETED_FN).await;
    let received = recorder(&observer, "test::proof");
    put(&runs, &ended("r-proof"));
    let states = Arc::new(Mutex::new(Vec::new()));
    let seen = states.clone();
    let handle = observer.observe_with(
        run("r-proof").capture([Capture::Output]),
        "test::proof",
        ObserverOptions::default().max_fires(1),
    );
    let _listener = handle.on_state_change(move |state, reason| {
        seen.lock().unwrap().push(format!("{state} {:?}", reason.map(|r| r.code.clone())));
    });
    received.wait_for("the one fire", 1).await;
    sleep(Duration::from_millis(500)).await;
    let answer = handle.ready().await;
    println!("PROOF states: {:?}", states.lock().unwrap());
    println!("PROOF ready(): {answer:?}");
    println!("PROOF received: {}", received.all().len());
    let error = answer.expect_err("ready() after the only fire");
    assert_eq!(error.invocation_error().unwrap().code, "MAX_FIRES");
    assert_eq!(received.all().len(), 1);
    observer.shutdown_async().await;
    host.shutdown_async().await;
    state.shutdown_async().await;
}
