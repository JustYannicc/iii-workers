
/// Real editors, from the network: text goes to the end of a draft, and the
/// editor's own state has it, not only the page.
#[tokio::test]
async fn real_editors_take_the_text_at_the_end() {
    // The suite runs each test again in a child with a home of its own; the
    // parent gets nothing. What a runner lacks fails in `boot`, not here.
    let Some(h) = boot().await else {
        return;
    };
    let client = register_worker(&h.engine_ws, InitOptions::default());
    sleep(Duration::from_millis(500)).await;
    let call = |function_id: &'static str, payload: serde_json::Value| {
        client.call(CallRequest {
            function_id: function_id.into(),
            payload,
            action: None,
            timeout_ms: Some(40_000),
        })
    };
    const QUILL: &str = r#"<!doctype html><title>quill</title><input id="other"><div id="box"><p>first</p><p>second</p></div>
        <script src="https://cdn.jsdelivr.net/npm/quill@2.0.3/dist/quill.js"></script>
        <script>const q = new Quill('#box'); window.state = () => q.getText().trim().split('\n').join('|');
        document.querySelector('.ql-editor').id = 'editor'; window.ready = true</script>"#;
    const LEXICAL: &str = r#"<!doctype html><title>lexical</title><input id="other"><div id="editor" contenteditable></div>
        <script type="module">
        import { createEditor, $getRoot, $createParagraphNode, $createTextNode } from 'https://esm.sh/lexical@0.38.2';
        import { registerRichText } from 'https://esm.sh/@lexical/rich-text@0.38.2?deps=lexical@0.38.2';
        const e = createEditor({ onError: (x) => { throw x } }); e.setRootElement(document.getElementById('editor')); registerRichText(e);
        e.update(() => { for (const t of ['first', 'second']) $getRoot().append($createParagraphNode().append($createTextNode(t))) });
        window.state = () => e.getEditorState().read(() => $getRoot().getChildren().map((n) => n.getTextContent()).join('|'));
        setTimeout(() => { window.ready = true }, 300)</script>"#;
    fn find(node: &serde_json::Value, id: &str) -> Option<String> {
        if node["id"] == id {
            return node["ref"].as_str().map(str::to_string);
        }
        let mut children = node["children"].as_array().into_iter().flatten();
        children.find_map(|child| find(child, id))
    }
    let mut wrong = Vec::new();
    for (name, html) in [("quill", QUILL), ("lexical", LEXICAL)] {
        for before in ["0", "other.focus(), 0"] {
            let opened = call("browser::sessions::start", json!({ "url": serve_html(html) })).await.expect("start");
            let id = opened["session_id"].as_str().expect("id").to_string();
            let eval = |expression: &str| call("browser::evaluate", json!({ "session_id": id, "expression": expression }));
            for _ in 0..60 {
                if eval("window.ready === true").await.expect("evaluate")["value"] == true { break; }
                sleep(Duration::from_millis(250)).await;
            }
            println!("{name}: before typing {}", eval("state()").await.expect("evaluate"));
            eval(before).await.expect("evaluate");
            let tree = call("browser::dom::read", json!({ "session_id": id, "depth": 20 })).await.expect("read");
            let editor = find(&tree["root"], "editor").expect("the editor's ref");
            let mut said = Vec::new();
            for text in ["X", " and more"] {
                said.push(call("browser::act", json!({ "session_id": id, "action": "type", "ref": editor, "text": text })).await.map_err(|e| e.to_string()));
                sleep(Duration::from_millis(400)).await;
            }
            let state = eval("state()").await.expect("evaluate");
            println!("{name} ({before}): {state} {said:?}");
            if state["value"] != "first|secondX and more" { wrong.push(format!("{name} ({before}): {state}")); }
            call("browser::sessions::stop", json!({ "session_id": id })).await.expect("stop");
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
    client.shutdown_async().await;
}
