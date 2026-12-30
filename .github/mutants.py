"""Takes one part out of the Gateway at a time and runs the tests that have to notice. Run in workers/gateway of a checkout of its own."""
import pathlib, re, subprocess, sys
MODELS, DISPATCH = "src/managed/models.ts", "src/team/dispatch.ts"
PLACES, BUSY = "tests/managed-places.test.ts", "tests/team-only-busy.test.ts"
PARTS = [
    ("an opened WebSocket leaves the queue", MODELS, "      visit?.leave();\n      // What runs on it", "      // What runs on it", PLACES),
    ("an opened WebSocket gives its place back", MODELS, "      place?.end();\n      client.report(101);", "      client.report(101);", PLACES),
    ("the Gateway says that it is a WebSocket", MODELS, 'places.enter(key, client.kind === "ws")', "places.enter(key)", PLACES),
    ("102 counts as running", MODELS, "        place?.admitted();\n", "", PLACES),
    ("content that has arrived waits again", MODELS, "    visit?.wait();\n", "", PLACES),
    ("the content is taken in before a refusal", MODELS, "    await takeIn(req);\n", "", PLACES),
    ("dispatch says that it was in vain", DISPATCH, "over?.(vain && !output.signal.aborted)", "over?.()", BUSY),
]
pathlib.Path("mutants.config.ts").write_text('import base from "./vitest.gateway.config.ts";\nexport default { ...base, test: { ...base.test, fsModuleCache: false } };\n')
def run(*files):
    done = subprocess.run(["pnpm", "exec", "vitest", "run", "--config", "mutants.config.ts", *files], capture_output=True, text=True)
    said = re.sub(r"\x1b\[[0-9;]*m", "", done.stdout + done.stderr)
    return done.returncode, re.findall(r"^ FAIL +(\S+ > .*)$", said, re.M), (re.search(r" Tests +(.*)", said) or [0, said[-1500:]])[1]
bad = 0
code, failed, tests = run(PLACES, BUSY, "tests/managed-share.test.ts", "tests/key-places.test.ts")
print("everything in place:", "green" if code == 0 else f"RED {failed}", tests, flush=True)
bad += code != 0
for name, file, old, new, test in PARTS:
    path = pathlib.Path(file); text = path.read_text()
    assert text.count(old) == 1, f"{name}: found {text.count(old)} times"
    path.write_text(text.replace(old, new))
    try:
        code, failed, tests = run(test)
    finally:
        path.write_text(text)
    print("noticed" if failed else "NOT NOTICED", "|", name, "|", tests, "|", sorted(set(failed)), flush=True)
    bad += not failed
pathlib.Path("mutants.config.ts").unlink()
sys.exit(bad > 0)
