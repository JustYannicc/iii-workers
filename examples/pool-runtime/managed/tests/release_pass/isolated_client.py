"""Only loopback and the local bridge to the installed Gateway are reachable."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

name, = sys.argv[1:]
assert name in ("codex", "claude")
links = json.loads(subprocess.check_output(["ip", "-j", "link", "show"]))
assert [link["ifname"] for link in links] == ["lo"]
subprocess.run(["ip", "link", "set", "lo", "up"], check=True)
os.setgroups([])
os.setgid(65534)
os.setuid(65534)
home = str(Path.cwd())
env = dict(PATH=os.defpath, HOME=home, TMPDIR=home, CODEX_HOME=home + "/.codex",
           CLAUDE_CONFIG_DIR=home + "/.claude", DISABLE_AUTOUPDATER="1",
           CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1", DO_NOT_TRACK="1", GIT_CONFIG_NOSYSTEM="1")
port = "18317"
origin = f"http://127.0.0.1:{port}"
key = sys.stdin.buffer.read().decode("ascii")
assert len(key) == 43
if name == "codex":
    Path(env["CODEX_HOME"]).mkdir(mode=0o700)
    env["POOL_TEST_KEY"] = key
    args = ["./codex", "exec", "--ephemeral", "--skip-git-repo-check", "-m", "gpt-5",
            "-c", 'model_provider="pools"', "-c", 'model_providers.pools.name="Pools"',
            "-c", f'model_providers.pools.base_url="{origin}/v1"', "-c", 'model_providers.pools.wire_api="responses"',
            "-c", 'model_providers.pools.env_key="POOL_TEST_KEY"', "-c", 'web_search="disabled"', "Say ab"]
else:
    env.update(ANTHROPIC_BASE_URL=origin, ANTHROPIC_AUTH_TOKEN=key)
    args = ["./claude", "--model", "gpt-5", "--no-session-persistence", "-p", "Say ab"]
with subprocess.Popen(["socat", f"TCP4-LISTEN:{port},bind=127.0.0.1,reuseaddr,fork", "UNIX-CONNECT:gateway.sock"],
                      stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as relay:
    try:
        end = time.monotonic() + 5
        endpoint = f"0100007F:{int(port):04X}"
        while not any(row.split()[1] == endpoint and row.split()[3] == "0A"
                      for row in Path("/proc/net/tcp").read_text().splitlines()[1:]):
            assert relay.poll() is None and time.monotonic() < end
            time.sleep(0.05)
        trace = Path("connect.log")
        try:
            result = subprocess.run(["strace", "-qq", "-f", "-e", "trace=connect", "-o", str(trace), *args], env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=80)
        except subprocess.TimeoutExpired:
            sys.exit(12)
        if result.returncode:
            diagnostic = (result.stdout + result.stderr).lower()
            for reason, code in ((b"permission denied", 13), (b"unknown model", 14), (b"unauthorized", 15),
                                 (b"400 bad request", 16), (b"403 forbidden", 17), (b"503 service", 18),
                                 (b"configuration error", 19)):
                if reason in diagnostic:
                    sys.exit(code)
            sys.exit(10)
        if result.stdout.strip() != b"ab":
            sys.exit(11)
        print("ab")
    finally:
        relay.terminate()
