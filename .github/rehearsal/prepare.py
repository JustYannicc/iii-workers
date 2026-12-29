"""Assemble only disposable test drivers. The two release sources come from git archive."""
import shutil
from pathlib import Path

fixtures = Path(__file__).resolve().parent
tests = Path("examples/pool-runtime/managed/tests")
target = tests / "build"


def edit(name, anchor, replacement):
    path = target / name
    text = path.read_text()
    assert text.count(anchor) == 1, (name, "unexpected fixture version")
    path.write_text(text.replace(anchor, replacement))


def include(*names):
    for name in names:
        shutil.copyfile(fixtures / name, target / name)


shutil.copytree(tests / "release_linux", target)
# Every pool's own words and the host's record stay in the log, whatever happened.
include("kept.py")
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
# Only for a release from before the repository's own fix. Docker can list the stopped registry in a state between running and gone. Name it and wait for that one container.
if "Unexpected container or registry state after stop" in (target / "build.py").read_text():
    edit("build.py", """        if rows not in (ident + " exited", ident + " removing"):
            print("Unexpected container or registry state after stop")
""", """        if rows not in (ident + " exited", ident + " removing"):
            if rows.split() == [ident, rows.split()[-1]] and time.monotonic() < deadline:
                print("Registry after stop:", rows.split()[-1])
                time.sleep(0.1)
                continue
            print("Unexpected container or registry state after stop")
""")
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

include("cases.py", "page.py")
edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-page": "--host-page",')
edit("check.py", '    if mode == "--grace":', '''    if mode == "--host-page":
        import page
        page.exercise(work, host, tasks, install, node_trust, supervise)
    elif mode == "--grace":''')
edit("usage.mjs", '      const slot = request.headers["chatgpt-account-id"];\n', """      const slot = request.headers["chatgpt-account-id"];
      if (existsSync(`${state}/control.json`)) {
        answerChatGPT(request, response, slot);
        return;
      }
""")
edit("usage.mjs", "export function serveUsage(port) {", (fixtures / "chatgpt.part.js").read_text() + "export function serveUsage(port) {")
