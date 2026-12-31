"""The engine's log of one pool, read several times. The engine keeps its newest 1,000 entries and forgets the older ones, so one look at the
end can miss what was written at a sign-in. Every read is searched. An entry itself is never told, only how many and whose."""
import json

import life
import observe
import printed
import trace_checks

KEPT = 1000
NAME = "the engine's log, read several times"


def ordered(rows):
    """The oldest first, each as one text that is the same whenever it is read. Pure."""
    return [text for _, text in sorted((int(row["timestamp_unix_nano"]), json.dumps(row, sort_keys=True)) for row in rows)]


def whose(rows):
    """{worker: how many}. A name that isn't one of the pool's own is not told. Pure."""
    found = {}
    for row in rows:
        name = (row.get("attributes") or {}).get("iii.worker")
        name = name if name in printed.SERVICES else "others"
        found[name] = found.get(name, 0) + 1
    return dict(sorted(found.items()))


def joined(one, two):
    """Whether nothing is missing between two reads: the last entry of the first one is still in the second. Pure."""
    return bool(one) and one[-1] in two


class EngineLog:
    def __init__(self, project):
        self.engine = observe.processes(project)["engine"]["Id"]
        self.reads = []

    def read(self, moment):
        """Never stops the job. A read that fails is told, and leaves a gap."""
        try:
            rows = trace_checks.call(self.engine, "engine::logs::list", {"limit": KEPT})["logs"]
            entries = ordered(rows)
            times = [int(row["timestamp_unix_nano"]) for row in rows]
            print(f"ENGINE'S LOG READ | {moment} | entries {len(rows)} of at most {KEPT} | over seconds",
                  round((max(times) - min(times)) / 1e9) if times else 0, "| of", whose(rows), flush=True)
        except Exception as error:  # noqa: BLE001 - told, and judged at the end
            print(f"ENGINE'S LOG READ | {moment} | NOT READ, {type(error).__name__}", flush=True)
            entries = None
        self.reads.append((moment, entries))

    def judge(self, host):
        """A gap is told and costs nothing. A secret does, and so does a last read that failed."""
        first, last = self.reads[0][1], self.reads[-1][1]
        print("ENGINE'S LOG | the first read goes back to its beginning", first is not None and len(first) < KEPT, flush=True)
        gaps = 0
        for (before, one), (after, two) in zip(self.reads, self.reads[1:]):
            fine = joined(one or [], set(two or ()))
            gaps += not fine
            print(f"ENGINE'S LOG | from '{before}' to '{after}' |", "nothing missing between them" if fine else "A GAP, entries may be missing", flush=True)
        wanted = printed.kinds(host, life.NAMED, life.ISSUED)
        texts = {moment: "\n".join(entries) for moment, entries in self.reads if entries is not None}
        found = printed.count(texts, wanted)
        printed.tell(NAME, found)
        different = len({entry for _, entries in self.reads for entry in entries or ()})
        print(f"SEARCHED | {NAME} | reads {len(texts)} of {len(self.reads)}, {different} different entries, {sum(map(len, texts.values()))} characters",
              f"| gaps {gaps} of {len(self.reads) - 1} | places with a secret {len(found)}", flush=True)
        assert printed.sure(wanted), "The search does not find its own control"
        assert not found, "A secret in the engine's log"
        assert last, "The last read of the engine's log failed or was empty"
