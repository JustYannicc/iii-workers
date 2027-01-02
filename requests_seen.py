"""Classify request differences without printing prompts, tool schemas or credentials."""
import base64
import json
import threading
import time

from replies import TEXT

lock = threading.Lock()
previous = None
last_response = None
lookups = 0
requests = 0
with_tools = 0
with_shell = 0
attached = False
PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC"


def user_image(messages):
    if not isinstance(messages, list):
        return None
    for m in reversed(messages):
        if not isinstance(m, dict) or m.get("role") != "user":
            continue
        parts = m.get("content")
        if not isinstance(parts, list):
            return None
        for part in parts:
            if part.get("type") not in ("image", "input_image", "image_url"):
                continue
            url = part.get("image_url", "")
            if isinstance(url, dict):
                url = url.get("url", "")
            data = part.get("source", {}).get("data", "") if not url else url.partition(";base64,")[2]
            if not data:
                continue
            try:
                raw = base64.b64decode(data, validate=True)
            except ValueError:
                continue
            if raw.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff", b"GIF8")) or raw[8:12] == b"WEBP":
                return "original" if data == PIXEL else "changed"
        return None
    return None


def describe(body):
    global previous, requests, with_tools, with_shell, attached
    with lock:
        requests += 1
        tools = bool(body.get("tools"))
        with_tools += int(tools)
        delta = None if last_response is None else round((time.monotonic() - last_response) * 1000)
        messages = body.get("input", body.get("messages", []))
        shell = any(t.get("function", t).get("name") in {"run_terminal_command", "Shell", "bash", "shell"}
                    for t in body.get("tools") or [])
        with_shell += int(shell)
        image = user_image(messages)
        attached |= shell and image is not None
        print("request", requests, "tool_count", len(body.get("tools") or []),
              "has_shell", shell, "user_image", image)
        text = json.dumps(messages)
        tail = json.dumps(messages[-1:]).lower()
        cues = [key for key in ("title", "summar", "suggest", "next prompt") if key in tail]
        same = previous == body
        same_messages = previous is not None and previous.get("input", previous.get("messages", [])) == messages
        changed = [key for key in ("model", "messages", "tools", "tool_choice", "input", "instructions",
                                   "max_tokens", "max_output_tokens", "stream", "temperature")
                   if previous is not None and previous.get(key) != body.get(key)]
        print("request", requests, "identical", same, "same_messages", same_messages, "changed_fields", changed,
              "includes_previous_reply", TEXT in text, "last_message_cues", cues, "ms_after_response", delta)
        print("high effort", "chat", body.get("reasoning_effort") == "high",
              "responses", (body.get("reasoning") or {}).get("effort") == "high",
              "messages", (body.get("output_config") or {}).get("effort") == "high",
              "thinking object", isinstance(body.get("thinking"), dict))
        previous = body


def sent():
    global last_response
    with lock:
        last_response = time.monotonic()
