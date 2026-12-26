"""Where a slow request's time went, from packets alone.

Lookups by the host and by each exit, and every connection to the address page and the provider, put in order.
The longest silence between two of them is where it waited.
"""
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
        return Timeline([row for cable, file in self.files.items() if cable != "lab-site" for row in lookups(file)]
                        + lookups(engine.file), connections(self.files["lab-site"]))


def fields(file, *names):
    args = [part for name in names for part in ("-e", name)]
    text = run("tshark", "-r", file, "-T", "fields", "-E", "separator=|", "-E", "occurrence=f", *args, check=False)
    return [line.split("|") for line in text.splitlines()]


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
    def __init__(self, asked, connected):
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
        waiting = [event for event in events if event[3] is None or event[3] > 1]
        return {"longest_silence": round(gap[1][0] - gap[0][0], 2), "after": gap[0][1], "before": gap[1][1],
                "slow_or_unanswered": waiting[:12], "events": events[:40]}
