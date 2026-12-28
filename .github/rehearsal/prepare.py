"""Assemble only disposable test drivers. The two release sources come from git archive."""
import os
import shutil
import sys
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


mode, = sys.argv[1:]
assert mode in ("long", "middle", "quick", "before")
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
edit("build.py", "    result = subprocess.run(args, capture_output=True, check=False, **kwargs)\n", """    result = subprocess.run(args, capture_output=True, check=False, **kwargs)
    for wait in (15, 45):
        refused = any(word in result.stderr.lower() for word in (
            b"unauthorized", b"failed to authorize", b"toomanyrequests", b"429", b"timed out", b"tls handshake", b"connection reset"))
        if not (result.returncode and refused and args[0] == "docker" and args[1] in ("run", "buildx")):
            break
        print("The registry refused", args[1], "- once more in seconds", wait, flush=True)
        time.sleep(wait)
        result = subprocess.run(args, capture_output=True, check=False, **kwargs)
""")

include("cases.py", "seats.py", "silence.py")
edit("silence.py", "@MODE@", mode)
edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-silence": "--host-silence",')
edit("check.py", '    if mode == "--grace":', '''    if mode == "--host-silence":
        import silence
        silence.exercise(work, host, tasks, install, node_trust, supervise)
    elif mode == "--grace":''')
edit("fixtures.py", "subjectAltName=DNS:chatgpt.com", "subjectAltName=DNS:api.anthropic.com,DNS:platform.claude.com")
# Both slots are Claude subscriptions. The made-up provider tells them apart by their token, and renews them.
lifetime = {"quick": 1200, "middle": 3600}.get(mode, 10800)
edit("records.mjs", "Buffer.from(`v1:codex:${slot}`)", "Buffer.from(`v1:claude:${slot}`)")
edit("records.mjs", '    Access: "fixture",', "    Access: `fixture-${slot}`,")
edit("records.mjs", '    Refresh: "fixture",', "    Refresh: `fixture-${slot}`,")
edit("records.mjs", "    Subject: slot,", """    Subject: `00000000-0000-4000-8000-0000000000${slot}`,
    Organization: `00000000-0000-4000-8000-0000000001${slot}`,
    Issued: new Date().toISOString(),""")
edit("records.mjs", "Date.now() + 86400000", f"Date.now() + {lifetime}000")
edit("usage.mjs", 'const host = "chatgpt.com";', 'const host = "api.anthropic.com";')
edit("usage.mjs", '''const connect = Buffer.concat([
  Buffer.from([5, 1, 0, 3, host.length]),
  Buffer.from(host),
  Buffer.from([1, 187]),
]);''', '''const signIn = "platform.claude.com";
const to = (name) =>
  Buffer.concat([
    Buffer.from([5, 1, 0, 3, name.length]),
    Buffer.from(name),
    Buffer.from([1, 187]),
  ]);''')
edit("usage.mjs", '      const slot = request.headers["chatgpt-account-id"];\n', """      if (host === "api.anthropic.com") {
        answerClaude(request, response);
        return;
      }
      const slot = request.headers["chatgpt-account-id"];
""")
edit("usage.mjs", "export function serveUsage(port) {",
     (fixtures / "claude.part.js").read_text().replace("@LIFETIME@", str(lifetime)) + "export function serveUsage(port) {")
edit("usage.mjs", '''      if (!bytes.equals(expected)) {
        socket.destroy();
        return;
      }
      if (expected !== connect) {
        expected = connect;
        socket.write(Buffer.from([5, 0]));
        return;
      }
''', '''      if (greeted) {
        if (!bytes.equals(to(host)) && !bytes.equals(to(signIn))) {
          socket.destroy();
          return;
        }
      } else if (bytes.equals(expected)) {
        greeted = true;
        socket.write(Buffer.from([5, 0]));
        return;
      } else {
        socket.destroy();
        return;
      }
''')
edit("usage.mjs", "    let expected = Buffer.from([5, 1, 0]);", "    const expected = Buffer.from([5, 1, 0]);\n    let greeted = false;")
edit("usage.mjs", "      const bytes = socket.read(expected.length);", "      const bytes = greeted ? socket.read() : socket.read(expected.length);")
