"""Turn the packaged Slack check into a pool whose limits end while it is watched. Made-up data only.

Run from a checkout of the candidate, beside ended.py: prepare.py claude|codex
"""
from pathlib import Path
import shutil
import sys

HERE = Path(__file__).resolve().parent
SOURCE = Path("examples/pool-runtime/managed/tests/release_linux")
# Git ignores this copy, and the build wants a checkout without changes.
TESTS = SOURCE.with_name("build")
kind, = sys.argv[1:]
assert kind in ("claude", "codex")


def replace(name, *pairs):
    path = TESTS / name
    text = path.read_text()
    for old, new in pairs:
        assert text.count(old) == 1, (name, old)
        text = text.replace(old, new)
    path.write_text(text)


shutil.copytree(SOURCE, TESTS)
# limits.json has the end of each limit. An answer after it shows the next period: Codex starts it
# at once, Claude with the next use.
ROLL = """const planned = (slot, seconds) => {
  const file = `${state}/limits.json`;
  if (!existsSync(file)) return;
  const { end, used } = JSON.parse(readFileSync(file, "utf8"))[slot][seconds];
  const over = Date.now() >= end * 1000;
  return { over, end: over ? end + seconds : end, used: over ? 0 : used };
};
"""
if kind == "codex":
    replace("usage.mjs", ("export function serveUsage(port) {", ROLL + "\nexport function serveUsage(port) {"), (
        """        reset_at: start + seconds,
      });""", """        reset_at: start + seconds,
        ...((row) => row && { used_percent: row.used, reset_at: row.end })(
          planned(slot, seconds)
        ),
      });"""))
else:
    replace("fixtures.py", ("subjectAltName=DNS:chatgpt.com", "subjectAltName=DNS:api.anthropic.com"))
    replace("records.mjs", ("Buffer.from(`v1:codex:${slot}`)", "Buffer.from(`v1:claude:${slot}`)"),
            ('    Access: "fixture",', "    Access: `fixture-${slot}`,"),
            ("    Subject: slot,", """    Subject: `00000000-0000-4000-8000-0000000000${slot}`,
    Organization: `00000000-0000-4000-8000-0000000001${slot}`,"""))
    replace("usage.mjs", ('const host = "chatgpt.com";', 'const host = "api.anthropic.com";'),
            ("export function serveUsage(port) {", ROLL + """
const claudeUsage = (slot) => {
  const now = Math.floor(Date.now() / 1000);
  const limit = (seconds) => {
    const row = planned(slot, seconds) ?? { end: now + seconds / 2, used: 10 };
    const unused = row.over && seconds === 18000;
    return {
      utilization: row.used,
      resets_at: unused ? null : new Date(row.end * 1000).toISOString(),
    };
  };
  const [session, week] = [limit(18000), limit(604800)];
  const row = (kind, { utilization, resets_at }) => ({
    kind,
    percent: utilization,
    resets_at,
    scope: null,
  });
  return {
    five_hour: session,
    seven_day: week,
    limits: [row("session", session), row("weekly_all", week)],
    extra_usage: { is_enabled: false },
  };
};

export function serveUsage(port) {"""),
            ('      const slot = request.headers["chatgpt-account-id"];\n', """      const slot = /^Bearer fixture-(a[12])$/u.exec(
        request.headers.authorization ?? ""
      )?.[1];
      if (slot) {
        const usage =
          request.method === "GET" &&
          request.url.split("?")[0] === "/api/oauth/usage";
        response.writeHead(usage ? 200 : 404, {
          "content-type": "application/json",
        });
        response.end(usage ? JSON.stringify(claudeUsage(slot)) : "{}");
        return;
      }
"""))
    # The Codex half of the file is never asked here.
    replace("slack_delivery.py", ('    "readings": ("codex",', '    "readings": ("claude",'))
# This check does not wait for a digest, so any hour is fine.
replace("check.py", ("            slack_delivery.check_clock()\n", "            pass\n"), (
    "        slack_delivery.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)\n",
    "        import ended\n"
    "        ended.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)\n"))
path = TESTS / "check.py"
text = path.read_text()
kept = "--preserve-env=GITHUB_ACTIONS,RUNNER_ENVIRONMENT"
assert text.count(kept) == 2
path.write_text(text.replace(kept, kept + ",ENDED_SOURCE,ENDED_KIND"))
shutil.copy(HERE / "ended.py", TESTS)
print("Prepared a", kind, "pool whose limits end while it is watched")
