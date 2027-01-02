"""Two builds of the router and the two OpenAI providers, each beside the released
providers that stay: does everything that goes through before still go through
after? A stand-in for every vendor keeps the requests. Made-up data, no model.

  mix.py IIIBIN BEFORE_DIR AFTER_DIR CHAT_DIR WORK_DIR
"""
import base64, gzip, http.server, json, os, pathlib, signal, subprocess, sys, threading, time

III, BEFORE, AFTER, CHAT, WORK = sys.argv[1], *[pathlib.Path(p).resolve() for p in sys.argv[2:6]]
PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
PDF = base64.b64encode(b"%PDF-1.4 made up for this test").decode()
WAV = base64.b64encode(b"RIFF\x24\0\0\0WAVEfmt made up, no sound in it").decode()
MODELS = {"anthropic": "claude-sonnet-4-6", "xai": "grok-4", "openai": "gpt-5.2", "openai-codex": "codex/future-model", "claude-code": "claude-code/claude-sonnet-4-6"}
ASTRA = "gpt-6.3-astra"

def sse(*events, names=False):
    out = ""
    for e in events:
        out += (f"event: {e['type']}\n" if names else "") + ("data: " + (e if isinstance(e, str) else json.dumps(e)) + "\n\n")
    return out.encode()

CHAT_SSE = sse({"choices": [{"index": 0, "delta": {"role": "assistant", "content": ""}}]}, {"choices": [{"index": 0, "delta": {"content": "Hello"}}]},
               {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}, {"choices": [], "usage": {"prompt_tokens": 12, "completion_tokens": 2}}, "[DONE]")
RESPONSES_SSE = sse({"type": "response.output_text.delta", "delta": "Hello"}, {"type": "response.completed", "response": {"id": "r1", "usage": {"input_tokens": 12, "output_tokens": 3}}})
CLAUDE_SSE = sse({"type": "message_start", "message": {"usage": {"input_tokens": 12}}}, {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
                 {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Hello"}}, {"type": "content_block_stop", "index": 0},
                 {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 2}}, {"type": "message_stop"}, names=True)
LISTS = {"anthropic": {"data": [{"id": MODELS["anthropic"], "display_name": "Claude Sonnet 4.6", "max_input_tokens": 200000, "max_tokens": 64000, "capabilities": {"image_input": {"supported": True}}}]},
         "xai": {"data": [{"id": "grok-4", "object": "model"}]}, "openai": {"data": [{"id": "gpt-5.2", "object": "model"}, {"id": ASTRA, "object": "model"}]},
         "openai-codex": {"models": [{"slug": "future-model", "display_name": "Future Model", "visibility": "list", "priority": 1, "context_window": 300000,
                                      "supported_reasoning_levels": [{"effort": "low"}], "input_modalities": ["text", "image"], "supported_in_api": False}]}}
LISTS["claude-code"] = LISTS["anthropic"]
ANSWERS = {"anthropic": CLAUDE_SSE, "claude-code": CLAUDE_SSE, "xai": CHAT_SSE, "openai": RESPONSES_SSE, "openai-codex": RESPONSES_SSE}

class Vendor(http.server.BaseHTTPRequestHandler):
    seen, lock = [], threading.Lock()
    def log_message(self, *a): pass
    def reply(self, kind, body):
        self.send_response(200); self.send_header("content-type", kind); self.send_header("content-length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        self.reply("application/json", json.dumps(LISTS[self.path.split("/")[1]]).encode())
    def do_POST(self):
        n = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(n) if n else b""
        if self.headers.get("content-encoding") == "gzip": raw = gzip.decompress(raw)
        who = self.path.split("/")[1]
        try: body = json.loads(raw)
        except ValueError: body = {"unreadable": raw[:200].hex(), "encoding": self.headers.get("content-encoding")}
        with self.lock: self.seen.append((who, self.path, body))
        self.reply("text/event-stream", ANSWERS[who])

def compose(port):
    def pkg(name, version, after=()): return f"  {name}: {{ worker: \"package://{name}\", version: \"{version}\", start_after: [{', '.join(after)}] }}\n"
    return (f"namespace: default\nstartup_timeout: 180s\nstop_timeout: 10s\nengine: {{ url: \"ws://127.0.0.1:{port}\" }}\ncontainers:\n"
            + pkg("state", "0.23.5") + pkg("secrets", "0.2.11") + pkg("queue", "0.22.6") + pkg("cron", "0.22.4") + pkg("fp", "0.4.17") + pkg("context-manager", "1.4.2")
            + "  iii-directory:\n    worker: package://iii-directory\n    version: \"1.5.2\"\n    config_override: { skills_folder: data/skills, agents_folder: agents, claude_skills_folder: \"\", registry_search: false, auto_download: false }\n"
            + pkg("provider-anthropic", "1.4.6", ["state"]) + pkg("provider-xai", "1.4.12", ["state"]))

class Stack:
    def __init__(self, name, programs, port):
        self.name, self.url, self.dir, self.procs = name, f"ws://127.0.0.1:{port}", WORK / name, []
        (self.dir / "agents").mkdir(parents=True); (self.dir / "codex").mkdir(); (self.dir / "claude").mkdir()
        self.http = http.server.ThreadingHTTPServer(("127.0.0.1", 0), type("V", (Vendor,), {"seen": [], "lock": threading.Lock()}))
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.seen, self.vendor = self.http.RequestHandlerClass.seen, f"http://127.0.0.1:{self.http.server_port}"
        part = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")
        token = ".".join([part({"alg": "none"}), part({"exp": 4102444800, "https://api.openai.com/auth": {"chatgpt_account_id": "made-up"}}), "x"])
        (self.dir / "codex/auth.json").write_text(json.dumps({"auth_mode": "chatgpt", "tokens": {"access_token": token, "id_token": token, "account_id": "made-up"}}))
        (self.dir / "claude/.credentials.json").write_text(json.dumps({"claudeAiOauth": {"accessToken": "made-up", "refreshToken": "made-up", "expiresAt": 4102444800000, "scopes": ["user:inference"], "subscriptionType": "max"}}))
        (self.dir / "worker-compose.yaml").write_text(compose(port))
        self.start("compose", [III, "compose", "--up", "-f", "worker-compose.yaml"], url=False)
        self.wait("state::get")
        entry = {"settings": {"model_manifest_url": ""}, "providers": {
            "anthropic": {"api_key": "made-up", "api_url": f"{self.vendor}/anthropic/v1/messages"}, "xai": {"api_key": "made-up", "api_url": f"{self.vendor}/xai/v1/chat/completions"},
            "openai": {"api_key": "made-up", "api_url": f"{self.vendor}/openai/v1/responses"}, "openai-codex": {"api_url": f"{self.vendor}/openai-codex/backend-api/codex/responses"},
            "claude-code": {"api_url": f"{self.vendor}/claude-code/v1/messages"}}}
        self.start("llm-router", [programs / "llm-router"]); self.wait("router::complete")
        self.call("configuration::set", {"id": "llm-router", "value": entry})
        for p in ("provider-openai", "provider-openai-codex"): self.start(p, [programs / p])
        self.start("provider-claude-code", [CHAT / "provider-claude-code"])
        for p in MODELS: self.wait(f"provider::{p}::stream")
        for p, model in MODELS.items():
            for _ in range(60):
                said = self.call(f"provider::{p}::refresh_models", {}, ok=False)
                rows = self.call("router::models::list", {"provider": p}, ok=False)
                if model in json.dumps(rows): break
                time.sleep(1)
            else: raise SystemExit(f"{self.name}: {p} never listed {model}: {json.dumps(said)[:400]}")
    def start(self, name, cmd, url=True):
        env = {k: v for k, v in os.environ.items() if k not in ("III_URL", "III_ENGINE_WS_URL")}
        env |= {"CODEX_HOME": str(self.dir / "codex"), "CODEX_BIN": "/bin/false", "CLAUDE_CONFIG_DIR": str(self.dir / "claude"), "III_TELEMETRY_ENABLED": "false"}
        if url: env["III_URL"] = self.url
        self.procs.append(subprocess.Popen([str(c) for c in cmd], cwd=self.dir, env=env, stdout=open(self.dir / f"{name}.log", "w"), stderr=subprocess.STDOUT, start_new_session=True))
    def call(self, fn, payload, ok=True):
        r = subprocess.run([III, "call", "--engine", self.url, fn, "--json", json.dumps(payload)], capture_output=True, text=True, timeout=120)
        try: out = json.loads(r.stdout)
        except ValueError: out = {"failed": (r.stdout + r.stderr)[-600:]}
        if ok and (r.returncode or "failed" in out): raise SystemExit(f"{self.name}: {fn} failed: {json.dumps(out)[:900]}")
        return out
    def wait(self, fn):
        for _ in range(240):
            if f'"{fn}"' in json.dumps(self.call("engine::functions::list", {"include_internal": True}, ok=False)): return
            time.sleep(1)
        raise SystemExit(f"{self.name}: {fn} never came")
    def stop(self):
        for p in reversed(self.procs):
            try: os.killpg(p.pid, signal.SIGTERM)
            except ProcessLookupError: pass
        for p in self.procs:
            try: p.wait(20)
            except subprocess.TimeoutExpired: os.killpg(p.pid, signal.SIGKILL)
        self.http.shutdown()

user = lambda *blocks: {"role": "user", "timestamp": 1, "content": [{"type": "text", "text": "What is this?"}, *blocks]}
picture = {"type": "image", "mime": "image/png", "data": PNG}
CASES = {
    "words": [user()],
    "picture": [user(picture)],
    "picture in a result": [user(), {"role": "assistant", "timestamp": 2, "stop_reason": "function_call", "model": "m", "provider": "p", "content": [{"type": "function_call", "id": "call-1", "function_id": "web::shot", "arguments": {}}]},
                            {"role": "function_result", "timestamp": 3, "function_call_id": "call-1", "function_id": "web::shot", "details": {}, "is_error": False, "content": [picture]}],
    "PDF by reference": [user({"type": "file", "attachment_id": "a_1", "name": "plan.pdf", "mime": "application/pdf", "size": 30})],
    "PDF as bytes": [user({"type": "document", "mime": "application/pdf", "data": PDF})],
    "sound": [user({"type": "audio", "mime": "audio/wav", "data": WAV})],
}
# A gateway on this machine and an empty `relay_urls`: the one model that takes sound gets none either.
FOR_ASTRA = "sound, GPT-6.3 Astra"
NOTHING_SENT = {"PDF as bytes", "sound", FOR_ASTRA}

def through_the_router(s):
    out = {}
    for p, model in MODELS.items():
        for case, messages in [*CASES.items(), *([(FOR_ASTRA, CASES["sound"])] if p == "openai" else [])]:
            start = len(s.seen)
            said = s.call("router::complete", {"provider": p, "model": ASTRA if case == FOR_ASTRA else model, "messages": messages, "session_id": "s-1", "request_id": f"r-{p}-{case.replace(' ', '-')}", "retry_max": 0}, ok=False)
            sent = [body for who, path, body in s.seen[start:]]
            out[p, case] = {"sent": sent, "answered": "Hello" in json.dumps(said), "said": json.dumps(said)[:500]}
    return out

def in_a_chat(s):
    """The harness of the server's next version: words, then a picture, a PDF and a recording attached by the person."""
    for p in ("session-manager", "harness"): s.start(p, [CHAT / p])
    s.wait("harness::send"); s.wait("session::put-attachment"); s.wait("context::assemble")
    rows = []
    for p, model in MODELS.items():
        def turn(message, session=None):
            start = len(s.seen)
            sent = s.call("harness::send", {"message": message, "provider": p, "model": model, **({"session_id": session} if session else {})})
            session = sent["session_id"]
            for _ in range(90):
                time.sleep(1)
                new = [b for who, _, b in s.seen[start:] if who == p]
                state = s.call("harness::status", {"session_id": session}, ok=False)
                if new and not any(f'"{k}"' in json.dumps(state.get("state", state.get("status", ""))) for k in ("running", "queued", "working")) and "Hello" in json.dumps(s.call("session::messages", {"session_id": session}, ok=False)): break
            return session, json.dumps(new)
        session, _ = turn({"role": "user", "timestamp": 1, "content": [{"type": "text", "text": "Hi there"}]})
        put = lambda name, mime, data: s.call("session::put-attachment", {"session_id": session, "name": name, "mime": mime, "data": data})["block"]
        _, sent = turn({"role": "user", "timestamp": 2, "content": [{"type": "text", "text": "Look at these"}, picture, put("plan.pdf", "application/pdf", PDF), put("memo.wav", "audio/wav", WAV)]}, session)
        rows.append((p, {"words": "Look at these" in sent, "picture": PNG in sent, "PDF's note": "plan.pdf" in sent, "recording's note": "memo.wav" in sent}))
    return rows

def run(name, programs, port):
    s = Stack(name, programs, port)
    try:
        router, chat = through_the_router(s), in_a_chat(s)
        leaked = [who for who, _, b in s.seen if WAV in json.dumps(b)]
        return router, chat, leaked
    except BaseException:
        for log in sorted(s.dir.glob("*.log")): print(f"--- {name}/{log.name}\n" + "\n".join(log.read_text(errors="replace").splitlines()[-25:]))
        raise
    finally: s.stop()

got = {}
threads = [threading.Thread(target=lambda n=n, d=d, p=p: got.__setitem__(n, run(n, d, p))) for n, d, p in (("before", BEFORE, 27710), ("after", AFTER, 27730))]
[t.start() for t in threads]; [t.join() for t in threads]
if len(got) != 2: sys.exit("a stack did not get through")
bad = []
print(f"{'provider':14}{'case':22}{'before':>16}{'after':>16}  same request")
for key in got["before"][0]:
    b, a = got["before"][0][key], got["after"][0][key]
    same = b["sent"] == a["sent"]
    word = lambda x: f"{len(x['sent'])} sent, {'ok' if x['answered'] else 'no'}"
    print(f"{key[0]:14}{key[1]:22}{word(b):>16}{word(a):>16}  {same}{'  picture in it' if PNG in json.dumps(a['sent']) else ''}")
    if key[1] in NOTHING_SENT: print(f"{'':16}after: {a['said'][:230]}")
    if not same: bad.append(f"{key}: another request\n  before {json.dumps(b['sent'])[:1500]}\n  after  {json.dumps(a['sent'])[:1500]}")
    if b["answered"] != a["answered"]: bad.append(f"{key}: another answer\n  before {b['said']}\n  after  {a['said']}")
    want = key[1] not in NOTHING_SENT
    if (len(a["sent"]) == 1 and a["answered"]) != want or (not want and a["sent"]): bad.append(f"{key}: expected {'an answer' if want else 'nothing sent'}: {a['said']}")
for name in ("before", "after"):
    print(f"\nin a chat, {name}:")
    for p, row in got[name][1]:
        print(f"  {p:14}" + ", ".join(f"{k}: {'yes' if v else 'NO'}" for k, v in row.items()))
    if got[name][2]: bad.append(f"{name}: a recording's bytes went to {got[name][2]}")
if got["before"][1] != got["after"][1]: bad.append("the chats differ")
if not all(v for _, row in got["after"][1] for v in row.values()): bad.append("something of a chat's message did not arrive")
print("\n" + ("\n".join(["RED:"] + bad) if bad else "GREEN: everything goes through as before, and no recording's bytes went anywhere"))
sys.exit(bool(bad))
