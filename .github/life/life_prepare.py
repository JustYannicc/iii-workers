"""Assemble the disposable test driver for one job about an account's life. The release itself comes from git archive."""
import json
import os
import shutil
import sys
from pathlib import Path

fixtures = Path(__file__).resolve().parent
tests = Path("examples/pool-runtime/managed/tests")
target = tests / "build"
OPUS, SONNET, HAIKU = "claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"


def edit(name, anchor, replacement):
    path = target / name
    text = path.read_text()
    assert text.count(anchor) == 1, (name, "unexpected fixture version", anchor[:60])
    path.write_text(text.replace(anchor, replacement))


def include(*names):
    for name in names:
        shutil.copyfile(fixtures / name, target / name)


def uuid(number):
    return f"00000000-0000-4000-8000-{number:012d}"


def slot(name, plan, *models, **more):
    """A sign-in that is due at once, so that the first start renews it."""
    provider = plan.split("-")[0]
    number = sum(ord(letter) * 256 ** at for at, letter in enumerate(name))
    return {"slot": name, "provider": provider, "plan": plan, "models": list(models), "expires": 5400,
            "subject": name if provider == "codex" else uuid(number),
            **({"organization": uuid(number + 10 ** 9)} if provider == "claude" else {}), **more}


def lives(**seconds):
    return {f"life-{name}": value for name, value in seconds.items()}


FAMILIES = "claude-families"
JOBS = {
    "renew": {
        "slots": [slot("a1", "codex-session", "gpt-5", "gpt-5.1", streams=20), slot("c2", "codex-week", "gpt-5", "gpt-5.2", streams=20),
                  slot("c3", "codex-session", "gpt-5.3"), slot("k1", FAMILIES, SONNET, OPUS, streams=20),
                  slot("k2", "claude-week", SONNET, HAIKU, streams=20)],
        "concurrent": 40,
        "switches": {**lives(a1=260, k1=260, c2=480, k2=480, c3=1500),
                     **{f"exchange-{name}": "slow 3" for name in ("a1", "c2", "c3", "k1", "k2")}},
    },
    "renew-killed": {
        "slots": [slot("a1", "codex-session", "gpt-5"), slot("k1", FAMILIES, SONNET), slot("k2", FAMILIES, SONNET, HAIKU),
                  slot("k3", FAMILIES, SONNET, "claude-opus-5-5"), slot("k4", FAMILIES, SONNET, "claude-opus-5"),
                  slot("k5", FAMILIES, SONNET, "claude-sonnet-5-5")],
        "switches": lives(k2=240, k3=240, k4=240, k5=240),
    },
    "renew-reader": {
        "slots": [slot("a1", "codex-session", "gpt-5"), slot("k1", FAMILIES, SONNET), slot("k2", FAMILIES, SONNET, HAIKU)],
        # Its renewal is due after five minutes, and its access ends in less than fifteen.
        "switches": lives(k2=600),
    },
    "renew-stops": {
        "slots": [slot("a1", "codex-session", "gpt-5", "gpt-5.1"), slot("c2", "codex-session", "gpt-5", "gpt-5.2"),
                  slot("k1", FAMILIES, SONNET, OPUS), slot("k2", FAMILIES, SONNET, HAIKU), slot("k3", FAMILIES, SONNET, "claude-opus-5-5"),
                  slot("k4", FAMILIES, SONNET, "claude-opus-5"), slot("k5", FAMILIES, SONNET, "claude-sonnet-5-5"),
                  slot("k6", FAMILIES, SONNET, "claude-sonnet-5")],
        "switches": lives(c2=300, k1=300, k2=300, k3=300, k4=300, k5=300, k6=300),
    },
    "renew-wrong": {
        "slots": [slot("a1", "codex-session", "gpt-5"), slot("k1", FAMILIES, SONNET),
                  slot("c2", "codex-session", "gpt-5", "gpt-5.1"), slot("c3", "codex-session", "gpt-5", "gpt-5.2"),
                  slot("c4", "codex-session", "gpt-5", "gpt-5.3"), slot("k2", FAMILIES, SONNET, OPUS),
                  slot("k3", FAMILIES, SONNET, "claude-opus-5-5"), slot("k4", FAMILIES, SONNET, "claude-opus-5"),
                  slot("k5", FAMILIES, SONNET, "claude-sonnet-5-5"), slot("k6", FAMILIES, SONNET, HAIKU),
                  slot("k7", FAMILIES, SONNET, "claude-sonnet-5")],
        "switches": lives(**dict.fromkeys(("c2", "c3", "c4", "k2", "k3", "k4", "k5", "k6", "k7"), 420)),
    },
    "sign-in": {
        "slots": [slot("k1", FAMILIES, OPUS, SONNET, HAIKU, empty=True), slot("x1", FAMILIES, outside=True, empty=True)],
    },
    "plans": {
        "slots": [slot("a1", "codex-session", "gpt-5", "gpt-5.1"), slot("c2", "codex-week", "gpt-5", "gpt-5.2"),
                  # A model that only one account offers brings a request to exactly this account.
                  slot("k1", FAMILIES, OPUS, SONNET, HAIKU, "claude-opus-5-5"), slot("k2", "claude-fable", OPUS, SONNET, HAIKU, "claude-opus-5"),
                  slot("k3", "claude-session", OPUS, SONNET, HAIKU), slot("k4", "claude-week", OPUS, SONNET, HAIKU)],
    },
}
MODULES = {"renew": "renew", "renew-killed": "renew_killed", "renew-reader": "renew_reader", "renew-stops": "renew_stops", "renew-wrong": "renew_wrong", "sign-in": "sign_in", "plans": "plans"}

mode, = sys.argv[1:]
# Whether a request goes on to another account when its own begins to renew. The tested source says so, nobody by hand.
moves = "renewing" in Path("workers/gateway/src/team/dispatch-attempt.ts").read_text()
finishes = None
if mode == "renew-killed":
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import writer_turn
    finishes = writer_turn.finishes()
job = {"job": mode, "free": moves, "finishes": finishes, "commit": os.environ.get("LATER_SHA", "")[:10], "fixed": os.environ.get("LIFE_FIXED") == "true",
       "told": os.environ.get("LIFE_TOLD") == "true", **JOBS[mode]}
shutil.copytree(tests / "release_linux", target)
# Regular captures are counted against the minutes in which a writer ran. The same file in every driver.
shutil.copyfile(fixtures / "captures.py", target / "captures.py")
for name in ("outputs.py", "printed.py"):
    shutil.copyfile(fixtures / name, target / name)
with (target / "database.py").open("a") as file:
    file.write("\n\nimport captures  # noqa: E402\n\nprovision = captures.counted(provision)\n")
# A command that ends otherwise than expected says why.
shutil.copyfile(fixtures / "cli_says.py", target / "cli_says.py")
wire = (target / "gateway_wire.py").read_text()
says = 'print("CLI result mismatch, exit", result.returncode)'
assert wire.count(says) == 1, "gateway_wire.py: unexpected fixture version"
(target / "gateway_wire.py").write_text(wire.replace(says, 'import cli_says\n            print("CLI result mismatch, exit", result.returncode, "| it said:", cli_says.words(result), flush=True)'))
include("cases.py", "life.py", "verdicts.py", "refusals.py", "crowd.py", "life_member.py", "life_session.py",
        "member_client.py", "member_session.py", "everything.py", MODULES[mode] + ".py",
        *(["engine_log.py"] if mode == "sign-in" else []))
shutil.copyfile(fixtures / "life_browser.py", target / "made_up_browser.py")
for name, place in (("life_provider", "usage"), ("life_records", "life_records"), ("life_panels", "life_panels")):
    shutil.copyfile(fixtures / f"{name}.mjs", target / f"{place}.mjs")
(target / "life_job.json").write_text(json.dumps(job))

edit("check.py", "HOST_MODES = {", f'HOST_MODES = {{\n    "--build-{mode}": "--host-{mode}",')
edit("check.py", '    if mode == "--grace":', f'''    if mode == "--host-{mode}":
        import {MODULES[mode]}
        {MODULES[mode]}.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
    elif mode == "--grace":''')

# A download that fails is tried once more. Only what fetches something, never a command of a test.
edit("build.py", "def run(*args, **kwargs):\n", '''def run(*args, **kwargs):
    try:
        return run_once(*args, **kwargs)
    except subprocess.CalledProcessError:
        if not (args[0] == "curl" and "--location" in args or args[:3] in (
                ("docker", "buildx", "build"), ("docker", "buildx", "inspect")) or args[:2] in (("pnpm", "install"), ("go", "build")) or args[-1] == DISTRIBUTION):
            raise
        print("Fetching once more", flush=True)
        time.sleep(10)
        return run_once(*args, **kwargs)


def run_once(*args, **kwargs):
''')

# The harness has two fixed Codex accounts. These jobs bring their own.
edit("fixtures.py", '''    accounts = [
        {
            "provider": "codex",
            "account": account,
            "bucket": f"proof-{account}",
            "maxStreams": 2,
            "models": [{"model": "gpt-5", "aliases": [], "restriction": None}],
        }
        for account in ("a1", "a2")
    ]
''', '''    slots = json.loads((HERE / "life_job.json").read_bytes())["slots"]
    pooled = [row for row in slots if not row.get("outside")]
    accounts = [
        {
            "provider": row["provider"],
            "account": row["slot"],
            "bucket": f"proof-{row['slot']}",
            "maxStreams": row.get("streams", 2),
            "models": [{"model": name, "aliases": [], "restriction": None} for name in row["models"]],
        }
        for row in pooled
    ]
''')
edit("fixtures.py", '"hosts": ["chatgpt.com"],',
     '"hosts": ["platform.claude.com", "api.anthropic.com", "auth.openai.com", "chatgpt.com"],')
edit("fixtures.py", '''    subprocess.run(["node", HERE / "records.mjs", inputs / "vault.key", vault_file],
                   capture_output=True, check=True)
''', '''    life = state / "life"
    life.mkdir(mode=0o700)
    _write(life / "slots.json", json.dumps(slots).encode(), 0o600)
    subprocess.run(["node", HERE / "life_records.mjs", inputs / "vault.key", life / "slots.json", vault_file,
                    life / "grants.json"], capture_output=True, check=True)
    for path in (life, *life.iterdir()):
        os.chown(path, 10001, -1)
''')
edit("fixtures.py", "subjectAltName=DNS:chatgpt.com",
     "subjectAltName=DNS:chatgpt.com,DNS:auth.openai.com,DNS:platform.claude.com,DNS:api.anthropic.com")
edit("fixtures.py", 'for account, reference in (("a1", "ref-a1"), ("a2", "ref-a2")):',
     'for account, reference in ((row["slot"], f"ref-{row[\'slot\']}") for row in pooled):')

# The store can lose its answers about one record that it has just saved, for as long as this process lives: the next
# pool has a new one. It can refuse to save one for a while, or save it, say so, and refuse to show it for a while.
edit("vault_worker.ts", 'import { readFileSync, writeFileSync, renameSync } from "node:fs";', '''import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";''')
edit("vault_worker.ts", '''    values.set(reference, input.value);
''', '''    values.set(reference, input.value);
    const armed = "/run/pool/state/hold-readback";
    if (existsSync(armed) && readFileSync(armed, "utf8") === input.name) {
      unlinkSync(armed);
      kept = reference;
    }
    const unreadable = "/run/pool/state/arm-unread";
    if (
      existsSync(unreadable) &&
      readFileSync(unreadable, "utf8") === input.name
    ) {
      renameSync(unreadable, "/run/pool/state/refuse-reads");
      unread = reference;
    }
''')
edit("vault_worker.ts", "const persist = () => {", 'let kept = "";\nlet unread = "";\nconst persist = () => {')
edit("vault_worker.ts", '''    if (!(await authorized(input._caller_worker_id))) return refused;
    return typeof input.reference''', '''    if (!(await authorized(input._caller_worker_id))) return refused;
    if (kept !== "" && input.reference === kept) {
      writeFileSync("/run/pool/state/held-readback", "held");
      await delay(30_000);
    }
    if (
      unread !== "" &&
      input.reference === unread &&
      existsSync("/run/pool/state/refuse-reads")
    ) {
      appendFileSync("/run/pool/state/refused-reads", "read\\n");
      return { error: { code: "SECRET_BACKEND_BUSY", message: "Later." } };
    }
    return typeof input.reference''')

edit("vault_worker.ts", """    const reference = `ref-${randomUUID()}`;
""", """    const refuses = "/run/pool/state/refuse-puts";
    if (existsSync(refuses) && readFileSync(refuses, "utf8") === input.name) {
      return { error: { code: "SECRET_BACKEND_BUSY", message: "Later." } };
    }
    // Only the first try hangs. A second one is saved at once.
    const holds = "/run/pool/state/hold-put";
    const held = existsSync(holds) && readFileSync(holds, "utf8") === input.name;
    if (held) {
      renameSync(holds, "/run/pool/state/saving");
      await delay(20_000);
      writeFileSync("/run/pool/state/saved-held", "saved");
    }
    const reference = `ref-${randomUUID()}`;
""")

# The office route can be away for a moment.
edit("egress_worker.ts", 'import { registerWorker } from "iii-sdk";', 'import { existsSync } from "node:fs";\n\nimport { registerWorker } from "iii-sdk";')
edit("egress_worker.ts", "    up: input.route === route,", '    up: input.route === route && !existsSync("/run/pool/state/route-down"),')

# One more kind of session for the administrator's machine.
edit("member_session.py", '''        {"member": member, "administrator": administrator}[sys.argv[1]]()''', '''        if sys.argv[1] == "life":
            # The steps import this file under its own name.
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            import life_session
            life_session.life()
        else:
            {"member": member, "administrator": administrator}[sys.argv[1]]()''')
edit("member_session.py", "env=env, stdin=subprocess.DEVNULL, timeout=330)", "env=env, stdin=subprocess.DEVNULL, timeout=1500)")
