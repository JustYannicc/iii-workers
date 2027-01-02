"""Classify request differences without printing prompts, tools or credentials."""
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


def describe(body):
    global previous, requests, with_tools
    with lock:
        requests += 1
        tools = bool(body.get("tools"))
        with_tools += int(tools)
        delta = None if last_response is None else round((time.monotonic() - last_response) * 1000)
        messages = body.get("input", body.get("messages", []))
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
