"""The bin and the versions on a real engine, with a real worker process and made-up notes.

Killed in the middle of emptying the bin and started again; a device that was away; an older copy put
back; changes made in the folder past the worker. Run at the repository's root after `pnpm engine`:
    python3 live_erase.py <the worker's name>
"""
import json, os, re, shutil, signal, subprocess, sys, tempfile, time
from ipaddress import ip_address
from pathlib import Path
from urllib.parse import urlparse

NAME, ROOT, N = sys.argv[1], Path.cwd(), 100
FOLDER = ROOT / "workers" / NAME
URL = re.search(r"III_URL=(\S+)", (ROOT / ".env").read_text())[1]
where = urlparse(URL)
assert ip_address(where.hostname).is_loopback and where.port != 49134, "only a scratch engine"
base = Path(tempfile.mkdtemp(prefix="notes-trial-")); vault = base / "vault"; bad = 0

def git(where, *args, days=None, text=None):
    env = dict(os.environ)
    for who in ("AUTHOR", "COMMITTER"): env |= {f"GIT_{who}_NAME": "laptop", f"GIT_{who}_EMAIL": "laptop@" + "device.obsidian.invalid"}
    if days is not None:
        env["GIT_AUTHOR_DATE"] = env["GIT_COMMITTER_DATE"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - days * 86400))
    return subprocess.run(["git", "-C", str(where), *args], check=True, capture_output=True, env=env, input=text).stdout

def holding(word=b"hunter"):
    ids = [l[5:] for l in git(vault, "cat-file", "--batch-all-objects", "--batch-check=%(objecttype) %(objectname)").split(b"\n") if l.startswith(b"blob ")]
    return git(vault, "cat-file", "--batch", text=b"\n".join(ids) + b"\n").count(word)

def say(what, ok, more=""):
    global bad
    bad += not ok
    print("OK  " if ok else "FAIL", what, f"({more})" if more else "", flush=True)

def call(function, payload):
    r = subprocess.run(["pnpm", "--silent", "call", function, json.dumps(payload)], capture_output=True, text=True, cwd=ROOT)
    return r.returncode, r.stdout + r.stderr

def start():
    log = open(base / "worker.log", "a")
    return subprocess.Popen(["node", "--import", "../../scripts/engine-check.ts", "src/index.ts"], cwd=FOLDER, env={**os.environ, "III_URL": URL}, stdout=log, stderr=log)

def stop(worker, how=signal.SIGTERM):
    worker.send_signal(how); worker.wait(30)

def until(what, done, seconds=60):
    end = time.time() + seconds
    while not done():
        if time.time() > end: raise TimeoutError(what)
        time.sleep(0.02)

listed = vault / ".git/obsidian-erased"
lines = lambda: len(listed.read_text().split()) // 2 if listed.exists() else 0
reads = lambda note: call(f"{NAME}::read", {"path": note})

# 100 notes a device made 60 days ago and deleted 50 days ago, half of them in a pack.
subprocess.run(["git", "init", "-q", "-b", "main", str(vault)], check=True)
for key, value in {"core.autocrlf": "false", "obsidian.vault": "true", "obsidian.wholefiles": "true", "gc.auto": "0"}.items(): git(vault, "config", key, value)
(vault / ".git/info/exclude").write_text(".*\n"); (vault / "Old").mkdir()
(vault / "Keep.md").write_text("# Keep\nthis stays\n")
secret = lambda i: f"# Note {i}\nthe password is hunter-{i}-x\n"
for half in (range(N // 2), range(N // 2, N)):
    for i in half: (vault / f"Old/n-{i}.md").write_text(secret(i))
    git(vault, "add", "-A"); git(vault, "commit", "-qm", "made", days=60 - half.start / 50)
    if half.start == 0: git(vault, "gc", "-q")
shutil.rmtree(vault / "Old"); git(vault, "add", "-A"); git(vault, "commit", "-qm", "deleted", days=50)
git(vault, "update-ref", "refs/obsidian/folder", "main")
older = base / "older"; shutil.copytree(vault, older)
say("made-up vault", holding() == N, f"{holding()} texts with the made-up password")

worker = start()
try:
    until("the settings entry", lambda: call("configuration::set", {"id": NAME, "value": {"folder": str(vault)}})[0] == 0)
    stop(worker); worker = start()
    until("the emptying to be under way", lambda: lines() >= 15)
    stop(worker, signal.SIGKILL); half = holding()
    say("killed in the middle of emptying the bin", 0 < half < N, f"{lines()} on the list, {half} texts still there")
    began = time.time(); worker = start()
    until("the rest to go", lambda: holding() == 0, 90)
    say("started again, it went on by itself", lines() == N, f"{lines()} on the list, 0 texts left, {time.time() - began:.1f} s")
    until("the worker", lambda: reads("Keep")[0] == 0)
    say("the other note reads", "this stays" in reads("Keep")[1])
    say("the bin is empty", re.search(r'"notes":\s*\[\s*\]', call(f"{NAME}::bin::list", {})[1]) is not None)
    missing = [l for l in git(vault, "rev-list", "--objects", "--all", "--missing=print").split(b"\n") if l.startswith(b"?")]
    say("only the erased texts are missing", len(missing) == N, str(len(missing)))

    # A device that was away: it sends an erased note, then a new one.
    push = lambda name, edits: call(f"{NAME}::sync::push", {"base": None, "device": "phone-trial", "operation": f"trial-{name}", "edits": edits})
    code, answer = push("old", [{"path": "Old/n-3.md", "content": secret(3)}])
    say("a device that was away cannot bring an erased note back", code != 0 and "erased" in answer and holding() == 0)
    code, answer = push("new", [{"path": "From the phone.md", "content": "new on the phone\n"}])
    say("its new note lands", code == 0 and "new on the phone" in reads("From the phone")[1], answer.strip()[-160:] if code else "")

    # Two changes in the folder past the worker, one after the other, and one after a kill.
    if NAME and (FOLDER / "src/watching.ts").exists():
        head = lambda: git(vault, "rev-parse", "main")
        for text in ("first by hand\n", "second by hand\n"):
            before = head(); (vault / "Keep.md").write_text(text); until("a version", lambda: head() != before, 30)
        stop(worker, signal.SIGKILL); (vault / "Keep.md").write_text("while it was away\n"); before = head(); worker = start()
        until("a version after the start", lambda: head() != before, 60)
        said = git(vault, "log", "-p", "--first-parent", "-m", "main", "--", "Keep.md").decode()
        say("every change made past the worker is a version", all(f"+{t}" in said for t in ("first by hand", "second by hand", "while it was away")))

    # An older copy put back, with the newer list beside it.
    stop(worker); vault.rename(base / "before"); shutil.copytree(older, vault); shutil.copy(base / "before/.git/obsidian-erased", listed)
    say("an older copy has the texts again", holding() == N)
    worker = start(); until("the older copy's texts to go", lambda: holding() == 0, 90)
    until("the worker", lambda: reads("Keep")[0] == 0)
    say("and loses them at the start", "this stays" in reads("Keep")[1])
except Exception as error:
    say(f"{type(error).__name__}: {error}", False); print((base / "worker.log").read_text()[-2500:])
finally:
    if worker.poll() is None: stop(worker)
    shutil.rmtree(base, ignore_errors=True)
sys.exit(bad > 0)
