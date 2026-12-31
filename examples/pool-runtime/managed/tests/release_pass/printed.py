"""Whether a container prints a secret. What is found is told by the container's name, the kind of secret and how often. The value itself
never gets into a message, an error or the log, which anybody can read."""
import base64
from contextlib import contextmanager
from pathlib import Path
import re

import outputs

PASSWORD = re.compile(r"postgres(?:ql)?://[^:/\s\"]+:([^@\s\"]+)@")
SERVICES = ("access", "engine", "gateway", "ledger", "pools", "proxy", "watch")
# These two hold the most secrets, and `run_socket.py` starts them so that whatever they print goes nowhere. What a container of theirs
# prints is the starter's own (`socket_access.py`): two fixed lines, once.
STARTER = {service: [f"{service} waiting for listeners", f"{service} listeners shared"] for service in ("pools", "proxy")}


def kinds(host, marks, issued):
    """{kind: values}. Each made-up token begins with its own mark. The rest was made for this run alone."""
    host = Path(host)
    texts = [path.read_text("utf-8", "replace") for folder in ("inputs", "provision") if (host / folder).is_dir()
             for path in sorted((host / folder).iterdir()) if path.suffix in (".dsn", ".json")]
    keys = {}
    for name in ("routing", "vault", "watch-alias"):
        path = host / "inputs" / f"{name}.key"
        if path.is_file():
            data = path.read_bytes()
            keys[f"the pool's {name} key"] = [data.decode().strip()] if re.fullmatch(rb"[0-9a-f]{64}\s*", data) else [
                data.hex(), base64.b64encode(data).decode().rstrip("="), base64.urlsafe_b64encode(data).decode().rstrip("=")]
    found = {**{f"{name} (made up)": [mark] for name, mark in marks.items()}, **keys,
             "a database password": sorted({password for text in texts for password in PASSWORD.findall(text)}), "a member's key or session": sorted(set(issued))}
    return {kind: values for kind, values in found.items() if values}


def count(texts, wanted):
    """{where: {kind: how often}}, only what is there. Pure."""
    rows = {where: {kind: sum(text.count(value) for value in values) for kind, values in wanted.items()} for where, text in texts.items()}
    return {where: {kind: often for kind, often in row.items() if often} for where, row in rows.items() if any(row.values())}


def sure(wanted):
    """Every single value is found when it stands in the middle of a line, or an empty result means nothing. Pure."""
    return bool(wanted) and all(len(value) >= 8 and count({"control": f'{{"a":"{value}"}}'}, {kind: [value]}) == {"control": {kind: 1}}
                                for kind, values in wanted.items() for value in values)


def tell(name, found):
    for where, row in sorted(found.items()):
        for kind, often in sorted(row.items()):
            print(f"SECRET PRINTED | {name} | {where} | {kind} | times {often}", flush=True)


def odd(service, text):
    """How many lines of the writer or the proxy are not the starter's two, once for each container. Also a missing one counts. Pure."""
    lines, two = outputs.own_lines(text), STARTER[service]
    if lines and lines == two * (len(lines) // 2):
        return 0
    return max(1, sum(line not in two for line in lines))


def readable(texts):
    """The writer and the proxy print nothing of their own, and the starter's lines show that they were read. Never tells a line, only how many."""
    found = {service: odd(service, texts.get(service, "")) for service in STARTER}
    print("LINES OF THE WRITER AND THE PROXY besides the starter's two", found, flush=True)
    assert not any(found.values()), "The writer or the proxy printed something, or was not read"


def late(name, whole):
    """The counter-check: a second reader attached to the running pool. It has to come out as too late for every one of the seven."""
    print(f"ATTACHED LATE ON PURPOSE | {name} | read from the first byte, by the reader's word", {service: whole.get(service) for service in SERVICES}, flush=True)
    assert all(whole.get(service) is False for service in SERVICES), "A reader that came late says that it heard everything"


def judge(name, texts, whole, wanted):
    """For a pool from its first container's start to its last one's end."""
    lines = {where: len(outputs.own_lines(text)) for where, text in sorted(texts.items())}
    partly = [where for where, all_of_it in sorted(whole.items()) if not all_of_it]
    print(f"PRINTED | {name} | lines of each container {lines} | not read from first to last byte {partly} | looked for",
          {kind: len(values) for kind, values in wanted.items()}, flush=True)
    found = count(texts, wanted)
    tell(name, found)
    assert sure(wanted), "The search does not find its own control"
    assert not found, "A container printed a secret"
    assert all(whole.get(service) for service in SERVICES), "A container of the pool was not read from its first byte to its last"
    readable(texts)


@contextmanager
def searched(name, host, marks, issued):
    """Around one pool, from before its first container is made until its last one is gone."""
    read = outputs.Outputs()
    try:
        yield
    except BaseException:
        # The pool's own trouble comes first. What was printed is still told.
        texts, _ = read.finish()
        tell(name, count(texts, kinds(host, marks, issued)))
        raise
    texts, whole = read.finish()
    judge(name, texts, whole, kinds(host, marks, issued))
