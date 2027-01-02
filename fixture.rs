use anyhow::{Result, bail};
use iii_sdk::{
    CallRequest, IIIClient, InitOptions, OutputStream, RegisterFunction, Source, errors::Error,
    register_worker,
};
use serde_json::{Value, json};
use std::{
    fs,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use tokio::time::{sleep, timeout};

const POST: &str = "harness::hook::on-post-call";

fn connect(name: &str) -> IIIClient {
    let url = std::env::var("III_URL").unwrap();
    let port: u16 = url
        .strip_prefix("ws://127.0.0.1:")
        .unwrap()
        .parse()
        .unwrap();
    assert!((23000..32000).contains(&port));
    register_worker(
        &url,
        InitOptions {
            metadata: Some(iii_sdk::iii::WorkerMetadata {
                name: name.into(),
                pid: Some(std::process::id()),
                ..Default::default()
            }),
            ..Default::default()
        },
    )
}
async fn call(c: &IIIClient, id: &str, payload: Value) -> Result<Value> {
    c.call(CallRequest {
        function_id: id.into(),
        payload,
        action: None,
        timeout_ms: Some(10000),
    })
    .await
    .map_err(|e| anyhow::anyhow!("{id}: {e}"))
}
async fn wait(c: &IIIClient, ids: &[&str], present: bool) -> Result<()> {
    for _ in 0..100 {
        if let Ok(result) = call(
            c,
            "engine::functions::list",
            json!({"include_internal":true}),
        )
        .await
            && let Some(rows) = result["functions"].as_array()
            && ids
                .iter()
                .all(|id| rows.iter().any(|r| r["function_id"] == *id) == present)
        {
            println!("Registered={present}: {ids:?}");
            return Ok(());
        }
        sleep(Duration::from_millis(250)).await;
    }
    bail!("registration deadline: {ids:?}")
}
fn router(c: &IIIClient, root: PathBuf) -> Arc<AtomicUsize> {
    let model = json!({"id":"fixture-model","provider":"scripted","context_window":32768,"max_output_tokens":4096,"supports_tools":true,"supports_thinking":false,"supports_vision":false,"supports_cache":false,"supports_structured_output":true,"takes_audio":false});
    for (id, value) in [
        ("router::models::get", json!({"model":model})),
        ("router::models::list", json!({"models":[model]})),
        ("router::models::supports", json!({"supported":true})),
        ("router::abort", json!({"ok":true})),
    ] {
        c.register_function(
            id,
            RegisterFunction::new(move |_: Value| Ok::<_, Error>(value.clone())),
        );
    }
    let count = Arc::new(AtomicUsize::new(0));
    let step = count.clone();
    c.register_function("router::chat",RegisterFunction::new_async(move |input:Value|{
        let n=step.fetch_add(1,Ordering::SeqCst);
        let cwd=root.clone();
        async move {
            let writer:OutputStream=serde_json::from_value(input["writer_ref"].clone()).map_err(|e|Error::Serde(e.to_string()))?;
            let (reason,block)=match n % 2 {
                0=>("function_call",json!({"type":"function_call","id":format!("call-{n}"),"function_id":"shell::exec","arguments":{"command":"sh","args":["-c",fs::read_to_string(cwd.join("command")).map_err(|e|Error::Handler(e.to_string()))?],"cwd":cwd}})),
                1=>("end",json!({"type":"text","text":"done"})),
                _=>return Err(Error::Handler("unexpected generation".into()))
            };
            let usage=json!({"input":10,"output":5});
            let message=json!({"role":"assistant","content":[block],"stop_reason":reason,"usage":usage,"provider":"scripted","model":"fixture-model","timestamp":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64});
            writer.send_text(&json!({"type":"done","message":message}).to_string()).await?;
            writer.close().await?;
            Ok::<_,Error>(json!({"ok":true,"provider":"scripted","model":"fixture-model","usage":usage,"stop_reason":reason}))
        }
    }));
    count
}
#[tokio::main]
async fn main() -> Result<()> {
    let root = PathBuf::from(std::env::var("PROJECT")?);
    if std::env::args().nth(1).as_deref() == Some("mask") {
        let c = connect("example-mask");
        c.register_function(
            "example::mask",
            RegisterFunction::new(|input: Value| {
                let text = if input["result"].to_string().contains("EXAMPLE-KEY-4792") {
                    "Key replaced"
                } else {
                    "Output replaced"
                };
                Ok::<_, Error>(json!({"decision":"continue","mutations":{
                    "content":[{"type":"text","text":text}],
                    "details":{"stdout":text,"stderr":"","exit_code":0,"duration_ms":12000,
                        "timed_out":false,"stdout_truncated":false,"stderr_truncated":false}
                }}))
            }),
        );
        wait(&c, &["example::mask", POST], true).await?;
        let binding = c.observe(Source::function(POST).args(json!({
            "functions":["shell::exec"],"timeout_ms":3000,"on_error":"fail_closed","changes_result":true
        })), "example::mask");
        timeout(Duration::from_secs(10), binding.ready())
            .await?
            .map_err(|e| anyhow::anyhow!("{e:?}"))?;
        fs::write(root.join("masked"), "ready")?;
        std::future::pending::<()>().await;
    } else {
        let c = connect("example-provider");
        router(&c, root.clone());
        wait(
            &c,
            &[
                "router::chat",
                "context::assemble",
                "session::create",
                "shell::exec",
                "shell::turns::get",
                "harness::send",
                "iii::background::running",
            ],
            true,
        )
        .await?;
        fs::write(root.join("ready"), "ready")?;
        std::future::pending::<()>().await;
    }
    Ok(())
}
