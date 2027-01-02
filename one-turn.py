"""Grok Build with no account, one explicit model, no external network."""
import json
import os
from pathlib import Path
from queue import Empty, Queue
import re
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from replies import ROUTES, TEXT, reply

API = sys.argv[1]
EXPECTED = ROUTES[API]
EXE = "/trial/grok"
URL = "http://127.0.0.1:18080/v1"
WORD = "runner-example-only"
HOME = Path.cwd()
PROJECT = HOME / "workspace"
PROJECT.mkdir()
env = dict(HOME=str(HOME), PATH=os.environ["PATH"], TMPDIR=str(HOME), NO_PROXY="127.0.0.1",
           III_ENGINE_WS_URL="ws://127.0.0.1:9", III_URL="ws://127.0.0.1:9",
           III_ENGINE_URL="ws://127.0.0.1:9", GROK_DISABLE_AUTOUPDATER="1")
version = subprocess.check_output([EXE, "--version"], env=env, cwd=PROJECT,
                                  text=True, timeout=20, stderr=subprocess.DEVNULL)
if not re.search(r"\bgrok 2\.0\.31\b", version):
    sys.exit("Unexpected Grok Build version.")
print("Grok Build 2.0.31", API)
folder = HOME / ".grok"
folder.mkdir(exist_ok=True)
env.update(GROK_HOME=str(folder), III_GATEWAY_WORD=WORD, XAI_API_KEY=WORD,
           GROK_XAI_API_BASE_URL=URL, GROK_DEFAULT_MODEL="trial", GROK_WEB_FETCH="0")
(folder / "config.toml").write_text(f'''[cli]
auto_update = false
[models]
default = "trial"
allowed_models = ["trial"]
session_summary = "trial"
image_description = "trial"
web_search = "trial"
[model.trial]
model = "m"
env_key = "III_GATEWAY_WORD"
api_backend = "{API}"
base_url = "{URL}"
context_window = 128000
max_completion_tokens = 8000
supports_backend_search = false
''')

calls = []
failures = []
COUNT = "/v1/messages/count_tokens"


class Gateway(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def respond(self, status, data, stream=False):
        self.send_response(status)
        self.send_header("Content-Type", "text/event-stream" if stream else "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)
        self.wfile.flush()

    def reject(self, reason):
        failures.append(reason)
        print("Unexpected request", reason, "status=400")
        self.respond(400, b'{"error":{"message":"Unexpected request"}}')

    def send_error(self, code, message=None, explain=None):
        failures.append("http")
        print("HTTP error status", code)
        self.close_connection = True
        self.respond(code, b"{}")

    def do_GET(self):
        self.reject("GET models" if self.path.startswith("/v1/models") else "GET other")

    def do_POST(self):
        path = self.path.partition("?")[0]
        route = next((k for k, v in ROUTES.items() if v == path), "other")
        count = API == "messages" and path == COUNT
        if count:
            route = "count_tokens"
        if path != EXPECTED and not count:
            if path.startswith("/v1/v1/"):
                route = "repeated version prefix"
            return self.reject("POST " + route)
        if not (self.headers.get("Authorization") == "Bearer " + WORD
                or self.headers.get("x-api-key") == WORD):
            return self.reject("authorization")
        try:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        except (TypeError, ValueError):
            return self.reject("invalid JSON or length")
        if not isinstance(body, dict) or body.get("model") != "m":
            return self.reject("wrong model")
        if count:
            print("POST count_tokens status=200")
            return self.respond(200, b'{"input_tokens":10}')
        stream = body.get("stream") is True
        main = "Say hello." in json.dumps(body.get("input", body.get("messages", [])))
        calls.append(main)
        number = len(calls)
        print(f"POST {route} #{number} status=200 stream={stream} prompt={main} tools={bool(body.get('tools'))}")
        self.respond(200, reply(API, stream, number), stream)


class Server(ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        # No exception message, request, or HTTP headers in the log.
        error = sys.exc_info()[0].__name__
        print("HTTP handler", error)
        if error not in ("ConnectionResetError", "BrokenPipeError"):
            failures.append("handler")


# Keep reading ACP after the prompt result. The CLI can deliver final text late.
lines = Queue()
chunks = []
updates = {}
known = {"agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update",
         "usage_update", "session_info_update", "config_option_update", "available_commands_update"}
reasons = {"end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled", "error"}


def read_stdout():
    for line in proc.stdout:
        lines.put(line)
    lines.put(None)


def send(**packet):
    proc.stdin.write(json.dumps(dict(jsonrpc="2.0", **packet)) + "\n")
    proc.stdin.flush()


def receive(timeout):
    line = lines.get(timeout=timeout)
    if line is None:
        raise EOFError
    try:
        packet = json.loads(line)
    except ValueError:
        return None
    if not isinstance(packet, dict):
        return None
    if "method" not in packet:
        return packet
    if "id" in packet:
        send(id=packet["id"], error={"code": -32601, "message": "Unavailable"})
    if packet["method"] == "session/update":
        update = packet["params"]["update"]
        kind = update.get("sessionUpdate")
        key = kind if kind in known else "other"
        updates[key] = updates.get(key, 0) + 1
        if kind == "agent_message_chunk":
            chunks.append(update.get("content", {}).get("text", ""))
    return None


def shape(obj):
    if not isinstance(obj, dict):
        return type(obj).__name__
    fields = ("code", "message", "data", "error", "status", "stopReason", "usage", "_meta")
    return {f: type(obj[f]).__name__ for f in fields if f in obj}


def ask(i, method, **params):
    send(id=i, method=method, params=params)
    end = time.monotonic() + 24
    while time.monotonic() < end:
        try:
            packet = receive(max(0, end - time.monotonic()))
        except Empty:
            break
        except EOFError:
            sys.exit(method + " ended without a result")
        if packet is None or packet.get("id") != i:
            continue
        if "error" in packet:
            error = packet["error"]
            code = error.get("code") if isinstance(error, dict) else None
            print(method, "error", shape(error), "code", code if type(code) is int else "other")
            if isinstance(error, dict):
                print("error data", shape(error.get("data")))
            sys.exit(1)
        result = packet.get("result") or {}
        print(method, "result", shape(result))
        if "error" in result:
            print(method, "result error", shape(result["error"]))
        return result
    sys.exit(method + " timed out")


def turn():
    init = ask(1, "initialize", protocolVersion=1, clientCapabilities={})
    if any(m["id"] == "xai.api_key" for m in init.get("authMethods", [])):
        ask(2, "authenticate", methodId="xai.api_key", _meta={"headless": True})
    opened = ask(3, "session/new", cwd=str(PROJECT), mcpServers=[])
    selected = any(o.get("category") == "model" and o.get("currentValue") == "trial"
                   for o in opened.get("configOptions", []))
    if not selected:
        sys.exit("Missing model confirmation")
    print("Model confirmed")
    result = ask(4, "session/prompt", sessionId=opened["sessionId"],
                 prompt=[dict(type="text", text="Say hello.")])
    reason = result.get("stopReason")
    print("stopReason", reason if reason in reasons else "other")
    end = time.monotonic() + 2
    while time.monotonic() < end:
        try:
            receive(max(0, end - time.monotonic()))
        except (Empty, EOFError):
            break
    if reason != "end_turn":
        sys.exit("Incomplete ACP turn")
    if TEXT not in "".join(chunks):
        sys.exit("Missing gateway reply in assistant chunks")
    print("ACP end_turn with matching assistant text")


gateway = Server(("127.0.0.1", 18080), Gateway)
threading.Thread(target=gateway.serve_forever, daemon=True).start()
with open(HOME / "stderr", "w") as log:
    proc = subprocess.Popen([EXE, "agent", "stdio"], env=env, cwd=PROJECT, stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=log, text=True)
    threading.Thread(target=read_stdout, daemon=True).start()
    try:
        turn()
    except Exception as exc:
        sys.exit("ACP exchange failed: " + type(exc).__name__)
    finally:
        try:
            proc.stdin.close()
        except BrokenPipeError:
            pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.terminate()
            proc.wait(timeout=5)
        gateway.shutdown()
        gateway.server_close()
        print("ACP updates", updates, "exit", proc.returncode, "requests", len(calls), "rejected", len(failures))
        text = (HOME / "stderr").read_text(errors="replace").lower()
        tags = ("invalid", "unexpected", "timeout", "parse", "stream", "missing field", "error")
        print("stderr categories", [tag for tag in tags if tag in text])
if failures or not any(calls):
    sys.exit("Expected only valid gateway calls, including the prompt.")
print("Gateway turn completed", API)
