"""Two fresh, local ACP examples using only the scratch workspace."""
import json

from replies import encode


def marker_tool(tools, kind, filename):
    """A side request can carry a different tool list than the actual turn."""
    names = {"command": {"bash", "shell", "run_shell_command", "run_terminal_command"},
             "file": {"write", "write_file", "write_to_file", "strreplace", "search_replace"}}
    # Prefer a direct write over an edit when both are available.
    def is_edit(tool):
        return tool.get("function", {}).get("name", "").lower() in ("strreplace", "search_replace")

    for tool in sorted(tools, key=is_edit):
        function = tool.get("function") or {}
        name = function.get("name", "").lower()
        if name not in names[kind]:
            continue
        params = function.get("parameters") or {}
        fields = params.get("properties") or {}
        if kind == "command":
            if "command" not in fields:
                continue
            args = {"command": "echo written > made.txt"}
            if "is_background" in fields:
                args["is_background"] = False
        else:
            path = next((key for key in ("path", "file_path", "filePath") if key in fields), None)
            if not path:
                continue
            # In the Shell preset Grok uses Cursor's Write and StrReplace.
            # An empty old_string creates a file with the edit tool.
            if is_edit(tool):
                if not {"old_string", "new_string"} <= fields.keys():
                    continue
                args = {path: filename, "old_string": "", "new_string": "written"}
                if "replace_all" in fields:
                    args["replace_all"] = False
            else:
                content = next((key for key in ("contents", "content") if key in fields), None)
                if not content:
                    continue
                args = {path: filename, content: "written"}
        if "description" in fields:
            args["description"] = "Write the example marker"
        if all(name in args for name in (params.get("required") or [])):
            return function["name"], args
    return None


class Card:
    def __init__(self, kind, workspace):
        self.kind = kind
        self.listed = False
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
        if self.kind == "file" and not self.listed and len(body["tools"]) > 1:
            functions = [tool.get("function", {}) for tool in body["tools"]]
            print("Offered tools", sorted(f.get("name", "") for f in functions))
            self.listed = True
        action = marker_tool(body["tools"], self.kind, str(self.path))
        if not action:
            # Answer this request normally. A later request can still offer the
            # marker tool. check() requires the call and a card at turn end.
            print("Marker tool unavailable in this request", self.kind)
            return None
        name, args = action
        print("Calling marker tool", name)
        self.called = True
        call = dict(id="call_marker", type="function",
                    function=dict(name=name, arguments=encode(args)))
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
        print("Card outcome", self.kind, "called", self.called, "cards", self.count,
              "allowed", self.allow, "marker", self.path.exists(), "tool_result", self.result)
        if not self.called or self.count != 1 or self.path.exists() != self.allow:
            raise AssertionError("Permission card outcome did not match")
        if self.allow:
            if self.path.read_text().strip() != "written" or not self.result:
                raise AssertionError("Missing tool result")
            self.path.unlink()
        print("Completed", self.kind, "permission card", "once" if self.allow else "decline")
