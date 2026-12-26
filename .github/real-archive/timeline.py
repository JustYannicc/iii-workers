"""Where a slow request's time went, from packets alone.

Lookups by the host and by each exit, and every connection to the address page and the provider, put in order.
The longest silence between two of them is where it waited.
"""
import re

from lab import ADDRESS, EXITS, HOST, PROVIDER, run

PLACES = {HOST: "host", ADDRESS: "address page", PROVIDER: "provider", **{ip: name for name, (_, ip) in EXITS.items()}}
KINDS = {"1": "IPv4", "28": "IPv6", "65": "HTTPS"}


class Wires:
    """Records the exits' lookups and what reaches the made-up site, outside the pool and its containers."""

    def __init__(self, lab):
        self.lab, self.files = lab, {}
        for namespace, _ in EXITS.values():
            cable = "lab-" + namespace
            self.files[cable] = lab.record(cable, "udp", "port", "53")
        self.files["lab-site"] = lab.record("lab-site", "tcp", "port", "443")

    def read(self, engine):
        return Timeline(calls(engine.calls) if engine.calls else [],
                        database(engine.file, engine.database) if engine.database else [], [row for cable, file in self.files.items() if cable != "lab-site" for row in lookups(file)]
                        + lookups(engine.file), connections(self.files["lab-site"]))


def fields(file, *names, only=None):
    args = [part for name in names for part in ("-e", name)]
    text = run("tshark", "-r", file, *(["-Y", only] if only else []), "-T", "fields", "-E", "separator=|", "-E", "occurrence=f", *args, check=False)
    return [line.split("|") for line in text.splitlines()]


MESSAGE = re.compile(rb'"type":"(invokefunction|invocationresult)","invocation_id":"([^"]+)","function_id":"([^"]+)"')
CALLER = re.compile(rb'"caller":\{[^}]*"worker_name":"([^"]+)"')


def calls(file):
    """Every call between workers and how long its answer took. Names and times only, never what was said."""
    streams, asked, found = {}, {}, []
    for at, stream, payload in fields(file, "frame.time_epoch", "tcp.stream", "tcp.payload", only="tcp.len > 0"):
        streams.setdefault(stream, []).append((float(at), bytes.fromhex(payload.replace(":", ""))))
    messages = []
    for parts in streams.values():
        text, starts = b"".join(part for _, part in parts), []
        length = 0
        for at, part in parts:
            starts.append((length, at))
            length += len(part)
        at = 0
        for match in MESSAGE.finditer(text):
            while at + 1 < len(starts) and starts[at + 1][0] <= match.start():
                at += 1
            caller = CALLER.search(text, match.end(), match.end() + 20_000) if match[1] == b"invokefunction" else None
            messages.append((starts[at][1], match[1], match[2], match[3].decode(), caller[1].decode() if caller else "?"))
    for at, kind, ident, function, caller in sorted(messages):
        if kind == b"invokefunction":
            asked[ident] = row = {"at": at, "end": None, "who": caller, "what": function}
            found.append(row)
        elif ident in asked:
            asked[ident]["end"] = asked[ident]["end"] or at
    return found


def database(file, port):
    """Each question to the database and how long its first answer took."""
    found, waiting = [], {}
    for at, stream, target in fields(file, "frame.time_epoch", "tcp.stream", "tcp.dstport",
                                     only=f"tcp.port == {port} && tcp.len > 0"):
        if target == str(port):
            if stream not in waiting:
                waiting[stream] = row = {"at": float(at), "end": None}
                found.append(row)
        elif stream in waiting:
            waiting.pop(stream)["end"] = float(at)
    return found


def lookups(file):
    asked, found = {}, []
    for at, source, target, ident, name, kind, answer in fields(
            file, "frame.time_epoch", "ip.src", "ip.dst", "dns.id", "dns.qry.name", "dns.qry.type",
            "dns.flags.response"):
        if not name:
            continue
        if answer in ("1", "True"):
            row = asked.pop((target, ident, name, kind), None)
            if row:
                row["end"] = float(at)
        elif (source, ident, name, kind) not in asked:
            row = {"at": float(at), "end": None, "who": PLACES.get(source, "host"),
                   "what": f"looks up {name} {KINDS.get(kind, kind)}"}
            asked[source, ident, name, kind] = row
            found.append(row)
    return found


def connections(file):
    streams = {}
    for at, source, target, stream, handshake in fields(
            file, "frame.time_epoch", "ip.src", "ip.dst", "tcp.stream", "tls.handshake.type"):
        row = streams.setdefault(stream, {"at": float(at), "who": PLACES.get(source, source),
                                          "what": "connects to " + PLACES.get(target, target), "hello": None})
        if handshake == "1":
            row["hello"] = float(at)
        row["end"] = float(at)
    return list(streams.values())


class Timeline:
    def __init__(self, called, stored, asked, connected):
        self.called, self.stored = called, stored
        self.rows = sorted([*asked, *connected], key=lambda row: row["at"])

    def between(self, start, end):
        """What one request, or a quiet span, cost in connections."""
        rows = [row for row in self.rows if start <= row["at"] <= end and row["what"].startswith("connects")]
        page = [row for row in rows if row["what"] == "connects to address page"]
        provider = [row["at"] for row in rows if row["what"] == "connects to provider"]
        return {"provider": len(provider), "page_direct": len([row for row in page if row["who"] == "host"]),
                "page_through_exit": len([row for row in page if row["who"] != "host"]),
                "page_seconds": round(sum(row["end"] - row["at"] for row in page), 3),
                "until_provider": round(provider[0] - start, 3) if provider else None}

    def around(self, start, end):
        events, moments = [], [(start, "the request starts"), (end, "the request ends")]
        for row in self.rows:
            if not start - 0.05 <= row["at"] <= end:
                continue
            took = None if row["end"] is None else round(row["end"] - row["at"], 3)
            events.append([round(row["at"] - start, 2), row["who"], row["what"], took])
            moments.append((row["at"], f"{row['who']} {row['what']}"))
            if row["end"] is not None and row["end"] <= end:
                moments.append((row["end"], f"end of: {row['who']} {row['what']}"))
        moments.sort()
        gap = max(zip(moments, moments[1:]), key=lambda pair: pair[1][0] - pair[0][0])
        def during(rows):
            """Those that were under way at any moment of the request, with None for no answer at all."""
            return [(row, None if row["end"] is None else round(row["end"] - row["at"], 2)) for row in rows
                    if row["at"] <= end and (row["end"] is None or row["end"] >= start)
                    # A connection that waits for news for minutes is no slow answer.
                    and row["at"] >= start - 40]

        ours = [(row, took) for row, took in during(self.called) if row["what"].startswith("tailscale::egress::")]
        slow = [(row, took) for row, took in during(self.called) if took is None or took >= 1]
        stored = during(self.stored)
        waiting = [event for event in events if event[3] is None or event[3] > 1]
        return {"longest_silence": round(gap[1][0] - gap[0][0], 2), "after": gap[0][1], "before": gap[1][1],
                "slow_or_unanswered": waiting[:12], "events": events[:40],
                "route_calls": [[round(row["at"] - start, 2), row["who"], row["what"].split("::")[-1], took]
                                for row, took in ours][:30],
                "slow_calls": [[round(row["at"] - start, 2), row["who"], row["what"], took] for row, took in slow][:12],
                "database": {"asked": len(stored), "slowest": max((took or 0 for _, took in stored), default=None),
                             "over_1_s": [[round(row["at"] - start, 2), took] for row, took in stored
                                          if took is None or took >= 1][:8]}}

    def own_calls(self, start, end):
        """The route's calls in a span, by who asked: how many, the middle, the slowest and how many took long."""
        groups = {}
        for row in self.called:
            if start <= row["at"] <= end and row["what"].startswith("tailscale::egress::"):
                took = None if row["end"] is None else row["end"] - row["at"]
                # A call by hand has a new name each time: its container and process.
                who = "by hand" if re.fullmatch(r"[0-9a-f]{12}:[0-9]+", row["who"]) else row["who"]
                groups.setdefault(f"{who} {row['what'].split('::')[-1]}", []).append(took)
        view = {}
        for name, times in groups.items():
            known = sorted(took for took in times if took is not None)
            view[name] = {"asked": len(times), "unanswered": len(times) - len(known),
                          "middle": round(known[len(known) // 2], 3) if known else None,
                          "slowest": round(known[-1], 2) if known else None,
                          "over_1_s": len([took for took in known if took >= 1])}
        return view
