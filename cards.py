"""Two fresh, local ACP examples using only the scratch workspace."""
import json

from replies import encode


class Card:
    def __init__(self, kind, workspace):
        self.kind = kind
        self.path = workspace / "made.txt"
        self.count = 0
        self.called = False
        self.result = False
        self.allow = False

    def permission(self, params):
        if self.path.exists():
            raise AssertionError("Unexpected marker before permission response")
        self.count += 1
        kind = "allow_once" if self.allow else "reject_once"
        option = next((o["optionId"] for o in params["options"] if o["kind"] == kind), None)
        if option is None:
            raise AssertionError("Missing single-use permission response")
        return {"outcome": {"outcome": "selected", "optionId": option}}

    def request(self, body, stream):
        if not body.get("tools"):
            return None
        latest = next((m for m in reversed(body["messages"]) if m["role"] in ("user", "tool")), {})
        if latest.get("role") == "tool":
            self.result = True
            return None
        if "Say hello." not in json.dumps(latest) or self.called:
            return None
        tools = [t.get("function", {}) for t in body["tools"]]
        names = ("bash", "Bash", "shell") if self.kind == "command" else ("write", "write_file", "Write")
        tool = next((t for t in tools if t.get("name") in names), None)
        if not tool:
            raise AssertionError("Expected a supported tool")
        props = tool["parameters"]["properties"]
        if self.kind == "command":
            args = {"command": "echo written > made.txt"}
            if "description" in props:
                args["description"] = "Write the example marker"
        else:
            field = next(key for key in ("path", "file_path", "filePath") if key in props)
            args = {field: str(self.path), "content": "written"}
        self.called = True
        call = dict(id="call_marker", type="function",
                    function=dict(name=tool["name"], arguments=encode(args)))
        if stream:
            call["index"] = 0
        message = dict(role="assistant", tool_calls=[call])
        usage = dict(prompt_tokens=10, completion_tokens=8, total_tokens=18)
        base = dict(id="chatcmpl-marker", created=1, model="m")
        if not stream:
            choice = dict(index=0, message=message, finish_reason="tool_calls")
            return encode(dict(base, object="chat.completion", choices=[choice], usage=usage)).encode()

        def frame(choices, tokens=None):
            data = dict(base, object="chat.completion.chunk", choices=choices, usage=tokens)
            return "data: " + encode(data) + "\n\n"
        return (frame([dict(index=0, delta=message, finish_reason=None)])
                + frame([dict(index=0, delta={}, finish_reason="tool_calls")])
                + frame([], usage) + "data: [DONE]\n\n").encode()

    def check(self):
        if not self.called or self.count != 1 or self.path.exists() != self.allow:
            raise AssertionError("Permission card outcome did not match")
        if self.allow:
            if self.path.read_text().strip() != "written" or not self.result:
                raise AssertionError("Missing tool result")
            self.path.unlink()
        print("Completed", self.kind, "permission card", "once" if self.allow else "decline")
