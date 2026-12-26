"""Every kind of plan side by side: drafted, declared, measured, serving, and each limit on the page."""
from contextlib import contextmanager
import json
from pathlib import Path
import re
import shutil
import subprocess
import time

import console_browser
import inside_panels
import life
import outside
import sampling
from cases import finish

MODELS = ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"]
FABLE = "claude-fable-5-2"
KEPT = Path("/tmp/console-pictures")
SHOWN = {"session": "Session", "five_hour": "Session", "week": "Weekly", "seven_day": "Weekly", "seven_day_opus": "Opus",
         "seven_day_sonnet": "Sonnet", "seven_day_fable": "Fable"}


def windows(host, slot):
    plan = life.plan_of(host, slot)
    return life.WINDOWS[plan] or ["session", "week"] if plan != "codex-week" else ["week"]


def used(host, slot, name):
    spent = life.folder(host) / f"spent-{slot}"
    if spent.exists() and name in spent.read_text().split():
        return 100
    return 3 + list(life.SLOTS).index(slot) * 7 + life.NAMES.index(name)


def newest(cluster):
    """None as long as the pool has no regular reading yet."""
    return json.loads(cluster.admin("""SELECT payload FROM public.watch_readings
        WHERE payload::jsonb->>'regular' = 'true' ORDER BY at_ms DESC LIMIT 1""", db="managed").strip() or b"null")


def measured(pool, child, name):
    """The newest regular reading holds each account's own limits with their own figures."""
    host = pool.host

    def right():
        return (row := newest(pool.cluster)) and compare(host, row)

    life.until("a reading with every account's limits", 200, right, every=10, child=child)
    KEPT.mkdir(parents=True, exist_ok=True)
    KEPT.chmod(0o755)
    row = newest(pool.cluster)
    # Made-up figures. A person compares the guide's own command with it afterwards.
    (KEPT / f"reading-{name}.json").write_text(json.dumps(row))
    (KEPT / f"reading-{name}.json").chmod(0o444)
    print("Reading", name, "holds every account with its own limits")


def compare(host, row):
    import base64
    import zlib
    layout = json.loads(zlib.decompress(base64.urlsafe_b64decode(row["layout"] + "=" * (-len(row["layout"]) % 4)), -15))
    at, seen = 0, []
    for slot in layout["slots"]:
        at += 1
        found = {}
        for window in slot["windows"]:
            left, _, _ = row["values"][at:at + 3]
            at += 3
            named = window.get("claudeWindow") or ("session" if window["periodMs"] == 18_000_000 else "week")
            found[named] = round((window["limit"] - left) / window["limit"] * 100)
        if slot["connected"] and not slot.get("unavailable"):
            seen.append((slot["provider"], tuple(sorted(found.items()))))
    wanted = {(life.SLOTS[slot]["provider"], tuple(sorted((name, used(host, slot, name)) for name in windows(host, slot))))
              for slot in life.pooled()}
    # Our own small requests add less than a point. Names in the reading are aliases, so figures tell the accounts apart.
    return len(wanted) == len(life.pooled()) and all(any(
        provider == other and [name for name, _ in figures] == [name for name, _ in others]
        and all(0 <= value - want <= 1 for (_, value), (_, want) in zip(others, figures))
        for other, others in seen) for provider, figures in wanted)


def panels(project):
    """What the page's own reads answer. Figures are pooled and made up."""
    script = Path(__file__).with_name("life_panels.mjs")
    result = subprocess.run([*inside_panels.command(project)[:-1], script], stdin=subprocess.DEVNULL, capture_output=True,
                            timeout=90)
    found = [line.removeprefix("LIFE ") for line in result.stdout.decode("utf-8", "replace").splitlines() if line.startswith("LIFE {")]
    return json.loads(found[-1]) if found else {}


def on_the_page(pool, project, child):
    """Balances appear at the next quarter of an hour, in bands of ten for a small team."""
    host = pool.host
    limits = life.until("balances after a quarter of an hour", 1100, lambda: panels(project).get("live-limits"),
                        every=20, child=child)
    rows = {(row["provider"], row["name"]): row for row in limits["rows"]}
    pooled = {}
    for slot in life.pooled():
        for name in windows(host, slot):
            pooled.setdefault((life.SLOTS[slot]["provider"], SHOWN[name]), []).append(100 - used(host, slot, name))
    for which, lefts in pooled.items():
        row, average = rows[which], sum(lefts) / len(lefts)
        total = sum(life.SLOTS[slot]["provider"] == which[0] for slot in life.pooled())
        print("On the page", *which, "of", row["total"], "measured", row["measured"], "without", row["without"],
              "band up to", row.get("upper"), "made-up average", round(average, 1))
        assert row["measured"] == len(lefts) == row["total"] and row["without"] == total - len(lefts)
        assert row["cadence"] == "quarter" and row["upper"] in {-(-value // 10) * 10 for value in (average, average - 1)}
    assert rows.keys() == pooled.keys()


@contextmanager
def spent(pool, slot, name):
    life.switch(pool.host, f"spent-{slot}", name)
    try:
        yield
    finally:
        life.unswitch(pool.host, f"spent-{slot}")


def spent_week(pool, project, child, slot, name, family):
    with spent(pool, slot, name):
        def shown():
            weeks = panels(project).get("claude-weeks") or {}
            return [row for row in weeks.get("resets", []) if row["family"] == family and row["at"]]
        rows = life.until(f"a spent {family} week on the page", 240, shown, every=15, child=child)
        assert sum(row["accounts"] for row in rows) == 1
        print("The page says that one account is out for the week for", family, "and when it is back")


def new_week(pool, task, project, key, child):
    """An account shows a Fable week for the first time. Only this account is left out until the declaration is renewed."""
    host = pool.host
    life.switch(host, "plan-k3", "claude-fable")
    since = time.time_ns() // 1_000_000 + 130_000
    time.sleep(140)
    state = life.until("a reading after the change", 150, lambda: (
        row := sampling.capture(sampling.status(pool.release, task))) and row[0] >= since, every=5, child=child)
    short, _ = life.writer_report(pool.release, task)
    print("Undeclared limit: readings go on", bool(state), "operator report", short)
    usable = [slot["connected"] and not slot.get("unavailable") for slot in layout_of(newest(pool.cluster))]
    print("Accounts measured meanwhile", sum(usable), "of", len(usable))
    for model in MODELS:
        assert life.serves(host, key, model, seconds=60, child=child)
    life.draft(host, pool.release, project, pool.inputs)
    text, = [block for block in outside.blocks(pool.release / "managed/release.md", "sh") if "previous.XXXXXXXX" in block]
    subprocess.run(["bash", "-euc", text], check=True, capture_output=True, timeout=30,
                   env={"INPUTS": str(pool.inputs), "TASK": str(task), "PATH": "/usr/sbin:/usr/bin:/sbin:/bin"})
    assert (pool.inputs / "expected-inventory.json").read_bytes() == (task / "inventory/expected.json").read_bytes()
    assert [path.name for path in (task / "inventory").iterdir()] == ["expected.json"]
    measured(pool, child, "after-renewed-declaration")


def layout_of(row):
    import base64
    import zlib
    return json.loads(zlib.decompress(base64.urlsafe_b64decode(row["layout"] + "=" * (-len(row["layout"]) % 4)), -15))["slots"]


def pictures(pool, name):
    console_browser.start(pool.release)
    try:
        with console_browser.tab(pool.host) as page:
            page.ask("panels")
            page.ask("pictures " + name)
    finally:
        console_browser.remove()


def with_fable(pool):
    """The guide's way to change the models: a new input directory, a round without the sign-in."""
    fresh = pool.host / "inputs-2"
    shutil.copytree(pool.inputs, fresh, copy_function=shutil.copy2)
    fresh.chmod(0o700)
    for path in (fresh / "expected-inventory.json", *fresh.glob("previous.*")):
        path.unlink()
    path = fresh / "accounts.json"
    accounts = json.loads(path.read_bytes())
    for row in accounts:
        if row["provider"] == "claude":
            row["models"].append({"model": FABLE, "aliases": [], "restriction": None})
    path.write_text(json.dumps(accounts, separators=(",", ":")) + "\n")
    pool.inputs = fresh


def exercise(work, host, tasks, install, node_trust, supervise, _):
    with life.Pool(work, host, tasks, install, node_trust, supervise).ready() as pool:
        with pool.case("every plan is drafted with its own limits", release=pool.release), \
                pool.first() as (child, task, project, token):
            pool.directory(project)
            life.declare(host, pool.release, project)
            life.healthy_report(pool.release, task, ["claude", "codex"], child=child)
        key = None
        with pool.case("measured, serving and on the page", release=pool.release), \
                pool.run("plans", console=True) as (child, task, project, token):
            key = life.key_of(host)
            with pool.case("each account's own limits in the reading"):
                measured(pool, child, "plans")
            with pool.case("every model serves"):
                for model in ["gpt-5", "gpt-5.1", "gpt-5.2", *MODELS]:
                    assert life.serves(host, key, model, seconds=60, child=child)
                print("Both Codex plans and all Claude models serve")
            with pool.case("each limit on the page"):
                on_the_page(pool, project, child)
            with pool.case("pictures of the page"):
                pictures(pool, "plans")
            for slot, name, family in (("k2", "seven_day_opus", "opus"), ("k2", "seven_day_fable", "fable")):
                with pool.case("a spent week for " + family):
                    spent_week(pool, project, child, slot, name, family)
            with pool.case("a spent session on one account"):
                with spent(pool, "k1", "five_hour"):
                    time.sleep(70)
                    for model in MODELS:
                        assert life.serves(host, key, model, seconds=30, child=child)
                    turns = [row for row in life.events(host, kind="turn", step="start")][-3:]
                    assert all(row["slot"] != "k1" for row in turns)
                    print("The account with the empty session gets no request")
            with pool.case("an account shows a new weekly limit"):
                new_week(pool, task, project, key, child)
        with pool.case("Fable for every Claude account", release=pool.release):
            with_fable(pool)
            with pool.run("fable-draft", "--snapshot-only") as (child, task, project, token):
                life.declare(host, pool.release, project, pool.inputs)
            with pool.run("fable", console=True) as (child, task, project, token):
                for model in [*MODELS, FABLE]:
                    assert life.serves(host, key, model, seconds=90, child=child)
                print("Fable serves beside the other models")
                measured(pool, child, "fable")
                life.healthy_report(pool.release, task, ["claude", "codex"], child=child)
                with pool.case("nothing secret"):
                    life.nothing_secret(host, tasks, project, pool.cluster)
                life.one_at_a_time(host)
    finish(pool.failures)
