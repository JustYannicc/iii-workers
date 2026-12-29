"""Assemble one job of the packaged Claude pool beside the candidate's own release tests. Run from a checkout of the candidate.

prepare.py JOB. Git ignores the copy, and the build wants a checkout without changes."""
import json
import os
from pathlib import Path
import shutil
import sys

HERE = Path(__file__).resolve().parent
TESTS = Path("examples/pool-runtime/managed/tests")
TARGET = TESTS / "build"
# The job, the module that runs it, and how long a made-up sign-in lasts in seconds.
JOBS = {
    "quick": ("silence", 1200), "middle": ("silence", 3600), "long": ("silence", 10800),
    "claude-back": ("there_and_back", 86400), "claude-back-moving": ("there_and_back", 86400),
    "claude-families": ("families", 86400), "claude-money": ("money", 86400), "claude-week": ("empty_week", 86400),
}


def edit(name, anchor, replacement, count=1):
    path = TARGET / name
    text = path.read_text()
    assert text.count(anchor) == count, (name, "unexpected fixture version", anchor[:60])
    path.write_text(text.replace(anchor, replacement))


job, = sys.argv[1:]
module, lifetime = JOBS[job]
shutil.copytree(TESTS / "release_linux", TARGET)
for source in sorted(HERE.glob("*.py")):
    if source.name != "prepare.py":
        assert not (TARGET / source.name).exists(), source.name
        shutil.copyfile(source, TARGET / source.name)
# Regular captures are counted against the minutes in which a writer ran. The same file in every driver.
with (TARGET / "database.py").open("a") as file:
    file.write("\n\nimport captures  # noqa: E402\n\nprovision = captures.counted(provision)\n")
# A command that ends otherwise than expected says why.
wire = (TARGET / "gateway_wire.py").read_text()
says = 'print("CLI result mismatch, exit", result.returncode)'
assert wire.count(says) == 1, "gateway_wire.py: unexpected fixture version"
(TARGET / "gateway_wire.py").write_text(wire.replace(says, 'import cli_says\n            print("CLI result mismatch, exit", result.returncode, "| it said:", cli_says.words(result), flush=True)'))
scripts = Path(os.environ.get("RELEASE_PASS", TESTS / "release_pass"))
for name in ("claude_weeks.mjs", "claude_seed_weeks.mjs", "claude_panels.mjs"):
    shutil.copyfile(scripts / name, TARGET / name)
# One made-up provider and its sign-ins stand where the release's own stand.
shutil.copyfile(scripts / "claude_provider.mjs", TARGET / "usage.mjs")
shutil.copyfile(scripts / "claude_records.mjs", TARGET / "records.mjs")
(TARGET / "chosen.json").write_text(json.dumps({"job": job, "lifetime": lifetime, "earlier": os.environ.get("EARLIER_CHECKOUT")}))
edit("fixtures.py", "subjectAltName=DNS:chatgpt.com", "subjectAltName=DNS:api.anthropic.com,DNS:platform.claude.com,DNS:chatgpt.com")
edit("fixtures.py", '(("a1", "ref-a1"), ("a2", "ref-a2"))', '(("a1", "ref-a1"), ("a2", "ref-a2"), ("c1", "ref-c1"))')

# Every pool's own words and the host's record stay in the log, whatever happened.
edit("check.py", """        finally:
            if child.poll() is None:
                child.terminate()
            result = child.wait(timeout=270)
""", """        finally:
            by_itself = child.poll() is not None
            if not by_itself:
                child.terminate()
            try:
                result = child.wait(timeout=270)
            finally:
                import kept
                kept.pool(release, task, log, child.returncode, by_itself)
""")
edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-claude": "--host-claude",')
edit("check.py", '    if mode == "--grace":', f'''    if mode == "--host-claude":
        import {module}
        {module}.exercise(work, host, tasks, install, node_trust, supervise)
    elif mode == "--grace":''')
# A registry can refuse a public image once. Nothing was tested then, so ask again twice.
edit("build.py", "    result = packaged.run(args, **kwargs)\n", """    result = packaged.run(args, **kwargs)
    for wait in (15, 45):
        refused = any(word in result.stderr.lower() for word in (
            b"unauthorized", b"failed to authorize", b"toomanyrequests", b"429", b"timed out", b"tls handshake", b"connection reset"))
        if not (result.returncode and refused and args[0] == "docker" and args[1] in ("run", "buildx")):
            break
        print("The registry refused", args[1], "- once more in seconds", wait, flush=True)
        time.sleep(wait)
        result = packaged.run(args, **kwargs)
""")
print("Prepared", job)
