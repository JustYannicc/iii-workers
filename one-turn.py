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

import requests_seen as seen
from cards import Card
from settings import settings
from replies import ROUTES, TEXT, reply

API, variant = sys.argv[1:]
configured = variant in ("profile", "command", "file", "vision")
print("variant", variant)
EXPECTED = ROUTES[API]
EXE = "/trial/grok"
URL = "http://127.0.0.1:18080/v1"
WORD = "runner-example-only"
HOME = Path.cwd()
PROJECT = HOME / "workspace"
PROJECT.mkdir()
card = Card(variant, PROJECT) if variant in ("command", "file") else None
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
if configured:
    env.update(GROK_MEMORY="0", GROK_SUBAGENTS="0", OTEL_SDK_DISABLED="true")
if configured or variant == "no-suggestions":
    env["GROK_PROMPT_SUGGESTIONS"] = "0"
if configured or variant == "no-refresh":
    env["GROK_TITLE_REFRESH"] = "0"
if configured or variant == "no-turn-summary":
    env["GROK_TURN_SUMMARY"] = "0"
summary = variant == "label-summary"
(folder / "config.toml").write_text(settings(API, URL, variant))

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
        if self.path.partition("?")[0] == "/v1/models":
            seen.lookups += 1
            return self.respond(404, b'{"error":{"message":"Only a model can be asked here."}}')
        self.reject("GET other")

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
        if not isinstance(body, dict):
            return self.reject("invalid body")
        is_summary = summary and body.get("model") == "m-summary"
        if body.get("model") != "m" and not is_summary:
            return self.reject("wrong model")
        if count:
            self.respond(200, b'{"input_tokens":10}')
            print("POST count_tokens status=200")
            return
        stream = body.get("stream") is True
        main = "Say hello." in json.dumps(body.get("input", body.get("messages", [])))
        calls.append(main and not is_summary)
        number = len(calls)
        seen.describe(body)
        if configured:
            for t in body.get("tools") or []:
                name = t.get("function", t).get("name", t.get("type", ""))
                if name.lower().replace("_", "") in ("websearch", "webfetch", "xsearch"):
                    failures.append("web tool")
                    print("Unexpected web tool in profile")
        tool = card.request(body, stream) if card else None
        data = tool or reply(API, stream, number)
        if is_summary:
            data = data.replace(b'"model":"m"', b'"model":"m-summary"')
        self.respond(200, data, stream)
        seen.sent()
        print(f"POST {route} #{number} status=200 stream={stream} summary_alias={is_summary} prompt={main} tools={bool(body.get('tools'))}")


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
    if card and packet["method"] == "session/request_permission":
        send(id=packet["id"], result=card.permission(packet["params"]))
        return None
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
    if not any(m["id"] == "xai.api_key" for m in init.get("authMethods", [])):
        sys.exit("No xai.api_key method")
    ask(2, "authenticate", methodId="xai.api_key", _meta={"headless": True})
    for attempt, allow in enumerate((False, True, False) if card else (False,)):
        chunks.clear()
        if card:
            card.count = 0
            card.called = card.result = False
            card.allow = allow
        exchange(3 + attempt * 2)
        if card:
            card.check()


def exchange(start):
    opened = ask(start, "session/new", cwd=str(PROJECT), mcpServers=[])
    selected = any(o.get("category") == "model" and o.get("currentValue") == "trial"
                   for o in opened.get("configOptions", []))
    if not selected:
        sys.exit("Missing model confirmation")
    print("Model confirmed")
    if variant == "effort":
        print("ACP effort selector", any(opt.get("category") == "thought_level"
                or opt.get("id") in ("effort", "reasoning_effort") for opt in opened.get("configOptions", [])))
    prompt = [dict(type="text", text="Say hello.")]
    if variant == "vision":
        prompt.append(dict(type="image", mimeType="image/png", data=seen.PIXEL))
    result = ask(start + 1, "session/prompt", sessionId=opened["sessionId"], prompt=prompt)
    reason = result.get("stopReason")
    print("stopReason", reason if reason in reasons else "other")
    end = time.monotonic() + 2
    while time.monotonic() < end:
        try:
            receive(max(0, end - time.monotonic()))
        except (Empty, EOFError):
            break
    if reason == "cancelled" and card and not card.allow:
        # Rejecting the call can end this prompt without an assistant message.
        # The caller still checks the exact card count and marker absence.
        return
    if reason != "end_turn":
        sys.exit("Incomplete ACP turn")
    if TEXT not in "".join(chunks):
        sys.exit("Missing gateway reply in assistant chunks")
    print("ACP end_turn with matching assistant text")


gateway = Server(("127.0.0.1", 18080), Gateway)
threading.Thread(target=gateway.serve_forever, daemon=True).start()
with open(HOME / "stderr", "w") as log:
    args = [EXE, "agent", "stdio"]
    if configured:
        args.insert(1, "--disable-web-search")
    proc = subprocess.Popen(args, env=env, cwd=PROJECT, stdin=subprocess.PIPE,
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
        print("requests with tools", seen.with_tools, "without", seen.requests - seen.with_tools,
              "GET /v1/models 404", seen.lookups)
        print("ACP updates", updates, "exit", proc.returncode, "requests", len(calls), "rejected", len(failures))
        text = (HOME / "stderr").read_text(errors="replace").lower()
        tags = ("invalid", "unexpected", "timeout", "parse", "stream", "missing field", "error")
        print("stderr categories", [tag for tag in tags if tag in text])
if variant == "vision" and seen.attached:
    sys.exit("Grok now forwards images with vision enabled. Recheck picture support.")
if not card:
    # The initial title and the conversation each have tools. The optional
    # last-turn summary is a third request with no tools.
    expected_summaries = 0 if configured or variant == "no-turn-summary" else 1
    if (seen.with_tools, seen.with_shell, seen.requests - seen.with_tools) != (2, 1, expected_summaries):
        sys.exit("Unexpected request count for " + variant)
if failures or not any(calls):
    sys.exit("Expected only valid gateway calls, including the prompt.")
print("Gateway turn completed", API)
