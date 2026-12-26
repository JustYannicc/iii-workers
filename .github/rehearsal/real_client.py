"""One short run of a real client in a network of its own, where only the installed Gateway can be reached."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

name, = sys.argv[1:]
assert [link["ifname"] for link in json.loads(subprocess.check_output(["ip", "-j", "link", "show"]))] == ["lo"]
subprocess.run(["ip", "link", "set", "lo", "up"], check=True)
os.setgroups([])
os.setgid(65534)
os.setuid(65534)
home, key = str(Path.cwd()), sys.stdin.buffer.read().decode("ascii")
PORT = 18317
origin = f"http://127.0.0.1:{PORT}"
env = dict(PATH=os.defpath, HOME=home, TMPDIR=home, CODEX_HOME=home + "/.codex", CLAUDE_CONFIG_DIR=home + "/.claude",
           DISABLE_AUTOUPDATER="1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1", DO_NOT_TRACK="1")
if name == "codex":
    Path(env["CODEX_HOME"]).mkdir(mode=0o700)
    env["POOL_TEST_KEY"] = key
    args = ["./codex", "exec", "--ephemeral", "--skip-git-repo-check", "-m", "gpt-5", "-c", 'model_provider="pools"',
            "-c", 'model_providers.pools.name="Pools"', "-c", f'model_providers.pools.base_url="{origin}/v1"',
            "-c", 'model_providers.pools.wire_api="responses"', "-c", 'model_providers.pools.env_key="POOL_TEST_KEY"',
            "-c", 'web_search="disabled"', "hello"]
else:
    env.update(ANTHROPIC_BASE_URL=origin, ANTHROPIC_AUTH_TOKEN=key)
    args = ["./claude", "--model", "claude-opus-5-6", "--no-session-persistence", "--tools", "", "-p", "hello"]
with subprocess.Popen(["socat", f"TCP4-LISTEN:{PORT},bind=127.0.0.1,reuseaddr,fork", "UNIX-CONNECT:gateway.sock"],
                      stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as relay:
    try:
        time.sleep(0.5)
        began = time.monotonic()
        try:
            result = subprocess.run(args, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=80)
            code, words = result.returncode, (result.stdout + result.stderr).decode("utf-8", "replace")
        except subprocess.TimeoutExpired:
            code, words = "still trying after 80 s", ""
        words = " ".join(words.replace(key, "KEY").split())
        print(json.dumps({"exit": code, "seconds": round(time.monotonic() - began, 1), "said": words[-220:]}))
    finally:
        relay.terminate()
