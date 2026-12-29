"""What the members' or administrator's command said when it ended otherwise than expected. Its sentences are fixed in the
command's own source. Anything that looks like a key, a code or an address is left out, and of a crash only its kind is told."""
import re

SECRET = re.compile(r"[A-Za-z0-9_\-+/=.]{24,}|://|@|[0-9a-f]{16,}")


def words(result):
    text = " ".join(result.stdout.decode("utf-8", "replace").split())
    if text and text != "ok":
        return "(a sentence that is not shown)" if SECRET.search(text) else text[:400]
    kind = re.search(r"^(?:Uncaught )?([A-Z]\w*(?:Error|Exception))\b", result.stderr.decode("utf-8", "replace"), re.M)
    code = re.search(r"\bcode: '([A-Z_]{3,40})'", result.stderr.decode("utf-8", "replace"))
    return "no sentence" + (f", {kind[1]}" if kind else "") + (f" {code[1]}" if code else "")
