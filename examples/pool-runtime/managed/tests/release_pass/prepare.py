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
MODES = ("administrator", "away", "checks", "claude", "console", "crashes", "database", "database-long", "drain", "early-warning", "exit-82", "exit-82-candidate", "exit-82-earlier",
         "everything", "first-start", "fresh", "gateway", "lost", "operator", "outside-engine", "outside-proxy",
         "outside-supervisor", "paid", "ports", "provisioning", "restarts", "short-pool", "signed-out-hour", "slack", "stale",
         "stops", "supervised", "watch-81", "watch-82", "weeks", "weeks-stop")
assert mode in MODES, mode
shutil.copytree(tests / "release_linux", target)
# Regular captures are counted against the minutes in which a writer ran. The same file in every driver.
shutil.copyfile(fixtures / "captures.py", target / "captures.py")
with (target / "database.py").open("a") as file:
    file.write("\n\nimport captures  # noqa: E402\n\nprovision = captures.counted(provision)\n")
# A command that ends otherwise than expected says why.
shutil.copyfile(fixtures / "cli_says.py", target / "cli_says.py")
wire = (target / "gateway_wire.py").read_text()
says = 'print("CLI result mismatch, exit", result.returncode)'
assert wire.count(says) == 1, "gateway_wire.py: unexpected fixture version"
(target / "gateway_wire.py").write_text(wire.replace(says, 'import cli_says\n            print("CLI result mismatch, exit", result.returncode, "| it said:", cli_says.words(result), flush=True)'))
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
if mode in ("ports", "stops"):
    edit("check.py", "HOST_MODES = {", f'HOST_MODES = {{\n    "--build-{mode}": "--host-{mode}",')
    if mode == "ports":
        include("ports.py")
        edit("check.py", "    if supervised_front:\n", '''    if task.name.startswith("port-"):
        command[2:3] = [HERE / "ports.py", task.name]
    if supervised_front:
''')
        extra = '''    if mode == "--host-ports":
        import ports
        ca = work / "ca"
        node_trust(host, ca)
        approval = json.loads((work / "approved.json").read_bytes())[1]
        candidate = install(work, host, approval, 2, 1)
        ports.exercise(ca, host, tasks, candidate, supervise, wait_ready)
'''
    else:
        include("planned.py")
        edit("client.mjs", 'import { readFileSync, statSync } from "node:fs";',
             'import { existsSync, readFileSync, statSync } from "node:fs";')
        anchor = "assert.equal(policy.status, 200);\n"
        edit("client.mjs", anchor, anchor + (fixtures / "turn.mjs").read_text())
        extra = '''    if mode == "--host-stops":
        import planned
        planned.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
'''
    edit("check.py", '    if mode == "--grace":', extra + '    elif mode == "--grace":')

if mode == "everything":
    include("cases.py", "everything.py")
    edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-everything": "--host-everything",')
    edit("check.py", '    if mode == "--grace":', '''    if mode == "--host-everything":
        import everything
        everything.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
    elif mode == "--grace":''')
    # One made-up account can report a reset 30 seconds or ten minutes past its full period.
    edit("usage.mjs", "      const window = (seconds) => ({", '''      const odd =
        slot === "a2" && existsSync(`${state}/odd-a2`)
          ? readFileSync(`${state}/odd-a2`, "utf8")
          : "";
      if (odd) {
        response.once("finish", () => writeFileSync(`${state}/odd-sent`, odd));
      }
      const window = (seconds) => ({''')
    edit("usage.mjs", "        reset_at: start + seconds,", '''        reset_at: odd
          ? Math.floor(Date.now() / 1000) + seconds + (odd === "late" ? 30 : 600)
          : start + seconds,''')
    # Three of the four phases run the earlier release, whose message ends after the first sentence.
    edit("slack_delivery.py", r'unavailable\. Look first at', r'unavailable\.(?: Look first at')
    edit("slack_delivery.py", r'may need a new sign-in\."', r'may need a new sign-in\.)?"')

if mode == "outside-supervisor":
    # It hangs before it dies, while the pool serves. The guide says: end it once with TERM, then with KILL.
    edit("outside.py", """            child.kill()
            child.wait(timeout=10)
            messages.wait("silent", seconds=120)
""", """            import signal
            child.send_signal(signal.SIGSTOP)
            messages.wait("silent", seconds=120)
            assert all(row["State"]["Running"] for row in observe.processes(project).values())
            free = subprocess.run(["flock", "--nonblock", "/var/lib/managed-pool/host.lock", "true"], check=False)
            found = subprocess.run(["pgrep", "-f", "managed/installed.py (start|upgrade)"], capture_output=True, text=True)
            print("Supervisor hangs, the pool runs on. The guide's lock line says it is gone:", free.returncode == 0,
                  "| its search finds", len(found.stdout.split()), "process, the right one:", str(child.pid) in found.stdout.split())
            assert free.returncode != 0
            child.terminate()
            time.sleep(20)
            assert child.poll() is None, "TERM ended it"
            print("TERM did nothing in 20 seconds")
            child.kill()
            child.wait(timeout=10)
            print("KILL ended it at once")
""")

if mode == "provisioning":
    include("cases.py", "guide_queries.py", "new_password.py")
    edit("inside_provisioning.py", "    alone(host, tasks, candidate, supervise, wait_ready, connector, check)\n    # The option", """    import new_password
    new_password.exercise(host, tasks, candidate.directory, supervise, wait_ready, connector)
    alone(host, tasks, candidate, supervise, wait_ready, connector, check)
    # The option""")
    edit("inside_provisioning.py", """        print("The replaced pool answers at the same address with the same bearer")
""", """        print("The replaced pool answers at the same address with the same bearer")
        import guide_queries
        guide_queries.exercise(host, cluster, connector)
""")

if mode == "crashes":
    include("cases.py", "outages.py", "crashes.py")
    edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-crashes": "--host-crashes",')
    edit("check.py", '    if mode == "--grace":', '''    if mode == "--host-crashes":
        import crashes
        crashes.exercise(True, (), work, host, tasks, install, node_trust, supervise)
    elif mode == "--grace":''')

if mode == "gateway":
    # The step before the model retries locks and releases both accounts in the database only, and the pool never hears
    # of that. It may still use the list of accounts it read less than half a second ago. Say what the pool itself
    # answers, since the fault "lost" hides it, and serve every request sent later than that.
    edit("gateway_cases.py", '''        """, db="managed")


def models(''', '''        """, db="managed")
        RELEASED[:] = [time.monotonic()]


def models(''')
    edit("gateway_cases.py", "def measured_turn(", "KEPT_LIST = 0.5\n" + '''RELEASED = []


def recorded(cluster):
    """Every request the pool recorded. A finished one moves from the second table to the first."""
    return json.loads(cluster.admin("""
        SELECT json_object_agg(delivery, json_build_array(status, input)) FROM (
          SELECT delivery, turn->>'status' AS status, turn->'input' AS input FROM public.ledger_attempts
          UNION ALL
          SELECT delivery, turn->>'status', turn->'input' FROM public.gateway_outbox
          WHERE turn->>'kind' IS DISTINCT FROM 'tool_week') records;
    """, db="managed").strip() or b"{}")


def pool_said(wire, before, after):
    status, fields, raw = wire.completed[-1][1]
    print("  the pool itself answered", status, "Retry-After", dict(fields).get("retry-after"),
          "" if status == 200 else raw[:200].decode(errors="replace"),
          "| provider turns, attempts, holds, charged, charged at", before, "to", after)
    try:
        return status, None if status == 200 else json.loads(raw)["error"]["code"]
    except (ValueError, KeyError, TypeError):
        return status, "unreadable"


def served_again(wire, key, cluster, state):
    refused, wrong = [], []
    first = quota(cluster, state)
    while True:
        known, before = recorded(cluster), quota(cluster, state)
        sent = time.monotonic() - RELEASED[0]
        wire.exchange_http(MODEL, TURN, headers(key), "lost")
        until = time.monotonic() + 3
        while (after := quota(cluster, state))[2] and time.monotonic() < until:
            time.sleep(0.05)
        print("Asked again, seconds after the release", round(sent, 3))
        status, code = pool_said(wire, before, after)
        # Zero: the pool refused by itself. None: unknown, so the request went to the proxy.
        print("  new records, status and input tokens", [row for ident, row in recorded(cluster).items() if ident not in known])
        if status == 200:
            break
        refused.append(round(sent, 3))
        if (status, code) != (503, "inventory_unavailable"):
            wrong.append(f"{status} {code}")
        if after[2] or after[3:] != before[3:]:
            wrong.append("charged or still open")
        if sent > KEPT_LIST:
            wrong.append(f"refused {sent:.3f} s after the release")
        if sent > 10:
            break
        # One key may ask 60 times a minute.
        time.sleep(0.05 if sent < 1 else 1)
    asked = quota(cluster, state)[0] - first[0]
    print("Refused at seconds after the release", refused, "| provider asked", asked, "times | wrong:", wrong or "nothing")
    assert status == 200, "The pool kept refusing after both accounts were released"
    assert asked == 1, "The provider saw another number of requests than were served"
    assert not wrong, "Another refusal than the kept list explains"


def measured_turn(''')
    edit("gateway_cases.py", """                    print("No provider receipt, public status", reply.result()[0])
""", """                    print("No provider receipt, public status", reply.result()[0])
                    pool_said(wire, before, quota(cluster, state))
""")
    edit("gateway_cases.py", """    for fault in ("down", "lost", None):
""", """    for fault in ("down", "lost", None):
        if fault == "lost":
            served_again(wire, key, cluster, state)
            before = steady_quota(cluster, state)
""")
    # Since #2016 the record of a refused request is written a moment later, together with others. It still has to come, once.
    edit("gateway_cases.py", """        after = quota(cluster, state)
        assert after == (before[0], before[1] + 1, 0, *before[3:])
""", """        after = steady_quota(cluster, state)
        assert after == (before[0], before[1] + 1, 0, *before[3:])
""")
    edit("gateway_cases.py", "def pool_said(", '''def steady_quota(cluster, state):
    """The same figures once nothing has been written for two seconds, at most fifteen seconds later."""
    began = since = time.monotonic()
    seen = quota(cluster, state)
    while time.monotonic() < min(since + 2, began + 15):
        time.sleep(0.1)
        if (now := quota(cluster, state)) != seen:
            seen, since = now, time.monotonic()
    print("Nothing more was written, last change after seconds", round(since - began, 1))
    return seen


def pool_said(''')
    # Since #2016 the writer says `102 Processing` to the Gateway once it has let a request through. The witness stands between the two
    # and takes the first head for the answer. It passes everything on unchanged, and reads the answer behind such words.
    edit("gateway_wire.py", "        reply = http.client.HTTPResponse(Bytes(raw))\n", """        final = raw
        while final.startswith(b"HTTP/1.1 102 "):
            self.interim += 1
            final = final.split(b"\\r\\n\\r\\n", 1)[1]
        reply = http.client.HTTPResponse(Bytes(final))
""")
    edit("gateway_wire.py", "        self.completed = []\n", "        self.completed = []\n        self.interim = 0\n")
    # A member's client reads the same way as the witness would, so it would see such a word as the answer. It never may.
    edit("gateway_wire.py", "            result = request(path, data, headers)\n", """            result = request(path, data, headers)
            assert result[0] >= 200 or result[0] == 101, "A member's client got a word that is only for the Gateway"
""")
    edit("gateway_cases.py", "        identity_refusal(wire, key, cluster, host / \"engine/state\")\n", """        identity_refusal(wire, key, cluster, host / "engine/state")
    print("Words of the writer to the Gateway before an answer", wire.interim, "| that reached a member's client 0")
    assert wire.interim > 0, "The writer never said it, so nothing was shown"
""")

if mode in ("checks", "crashes", "away", "drain", "lost", "paid"):
    # A model answer that runs for 45 seconds.
    edit("usage.mjs", '''          response.writeHead(200, { "content-type": "text/event-stream" });
''', '''          response.writeHead(200, { "content-type": "text/event-stream" });
          if (existsSync(`${state}/slow-stream`)) {
            const frame = (value) =>
              response.write(`data: ${JSON.stringify(value)}\\n\\n`);
            const part = { output_index: 0, content_index: 0, item_id: "m" };
            frame({
              type: "response.created",
              response: { id: "resp", created_at: 1, model: "gpt-5", status: "in_progress", output: [] },
            });
            frame({
              type: "response.output_item.added",
              output_index: 0,
              item: { type: "message", role: "assistant", id: "m", content: [] },
            });
            frame({
              type: "response.content_part.added",
              ...part,
              part: { type: "output_text", text: "" },
            });
            for (let i = 0; i < 45 && !response.destroyed; i += 1) {
              frame({ type: "response.output_text.delta", ...part, delta: "a" });
              await delay(1000);
            }
          }
''')

if mode == "drain":
    include("cases.py", "outages.py", "crashes.py", "new_password.py", "drain.py")
    edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-drain": "--host-drain",')
    edit("check.py", '    if mode == "--grace":', '''    if mode == "--host-drain":
        import drain
        drain.exercise(work, host, tasks, install, node_trust, supervise)
    elif mode == "--grace":''')
    # The file says how many seconds the answer runs. A reply without a first byte is held longer than a stop in a hurry.
    edit("usage.mjs", "for (let i = 0; i < 45 && !response.destroyed; i += 1) {",
         'const seconds = Number(readFileSync(`${state}/slow-stream`, "utf8"));\n            for (let i = 0; i < seconds && !response.destroyed; i += 1) {')
    edit("usage.mjs", "Date.now() + 7000", "Date.now() + 25000")

if mode in ("lost", "paid"):
    include("paid.py")
    # A reading that fails, and an extra limit that is used up, for one account.
    edit("usage.mjs", """      response.writeHead(200, { "Content-Type": "application/json" });
""", """      if (existsSync(`${state}/fail-usage-${slot}`)) {
        response.writeHead(500).end();
        return;
      }
      response.writeHead(200, { "Content-Type": "application/json" });
""")
    edit("usage.mjs", "        JSON.stringify({\n          rate_limit: {", """        JSON.stringify({
          ...(existsSync(`${state}/extra-${slot}`) && {
            additional_rate_limits: [
              { limit_name: "review", rate_limit: { allowed: false, limit_reached: true } },
            ],
          }),
          rate_limit: {""")
if mode == "lost":
    include("lost.py")
    # The provider does not accept this account's sign-in any more.
    edit("usage.mjs", "      if (existsSync(`${state}/fail-usage-${slot}`)) {\n", """      if (existsSync(`${state}/refuse-usage-${slot}`)) {
        response.writeHead(401).end();
        return;
      }
      if (existsSync(`${state}/fail-usage-${slot}`)) {
""")
if mode in ("checks", "lost", "paid"):
    include("cases.py", "everything.py", "checks.py", "outages.py", "crashes.py", "credits.py")
    # Which account a request reached, and what the provider says about bought credits.
    edit("usage.mjs", "          appendFileSync(`${state}/turns`, \"1\");\n",
         "          appendFileSync(`${state}/turns`, \"1\");\n          appendFileSync(`${state}/turns-${slot}`, \"1\");\n")
    edit("usage.mjs", "      const complete = slot === \"a1\" ||", "      appendFileSync(`${state}/readings-${slot}`, \"1\");\n      const complete = slot === \"a1\" ||")
    edit("usage.mjs", "          rate_limit: {", """          ...(existsSync(`${state}/credits-${slot}`) && {
            credits: JSON.parse(readFileSync(`${state}/credits-${slot}`, "utf8")),
          }),
          rate_limit: {""")
    edit("check.py", "HOST_MODES = {", f'HOST_MODES = {{\n    "--build-{mode}": "--host-{mode}",')
    edit("check.py", '    if mode == "--grace":', f'''    if mode == "--host-{mode}":
        import {mode}
        {mode}.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
    elif mode == "--grace":''')
    edit("check.py", "stop_phase=None, slack=False):", "stop_phase=None, slack=False, new_engine=False):")
    edit("check.py", '''    if provisioning:
        command.append("--provisioning")
''', '''    if provisioning:
        command.append("--provisioning")
    if new_engine:
        command.append("--new-engine")
''')
    # The made-up store notes every read and can refuse one of them.
    edit("vault_worker.ts", 'import { readFileSync, writeFileSync, renameSync } from "node:fs";', '''import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";''')
    edit("vault_worker.ts", '''    if (!(await authorized(input._caller_worker_id))) return refused;
    return typeof input.reference''', '''    if (existsSync("/run/pool/state/refuse-once")) {
      unlinkSync("/run/pool/state/refuse-once");
      appendFileSync("/run/pool/state/vault-reads", "r");
      return refused;
    }
    appendFileSync("/run/pool/state/vault-reads", "1");
    if (!(await authorized(input._caller_worker_id))) return refused;
    return typeof input.reference''')

if mode == "early-warning":
    include("early_warning.py", "seed_hour.mjs")
    # Three models on every account.
    models = ("gpt-5", "gpt-5-codex", "gpt-5-mini")
    edit("fixtures.py", '"models": [{"model": "gpt-5", "aliases": [], "restriction": None}],',
         f'"models": [{{"model": name, "aliases": [], "restriction": None}} for name in {models!r}],')
    edit("sampling.py", '"models": [{"model": "gpt-5", "restricted": False}],',
         f'"models": [{{"model": name, "restricted": False}} for name in {models!r}],')
    edit("snapshot.py", 'assert len(snapshot["inventory"]) == len(snapshot["capabilities"]) == 2',
         'assert len(snapshot["inventory"]) == 6 and len(snapshot["capabilities"]) == 2')
    # The provider's answers follow a file, whole percents as in reality.
    edit("usage.mjs", "        reset_at: start + seconds,\n", """        reset_at: start + seconds,
        ...(existsSync(`${state}/balances.json`) &&
          JSON.parse(readFileSync(`${state}/balances.json`, "utf8"))[seconds]),
""")
if mode == "stale":
    include("cases.py", "stale.py")
    # limits.json has the end of each limit. ChatGPT starts the next period at once. A limit that is gone reads null until then.
    edit("usage.mjs", "export function serveUsage(port) {", """const planned = (slot, seconds) => {
  const file = `${state}/limits.json`;
  if (!existsSync(file)) return;
  const { end, used, gone } = JSON.parse(readFileSync(file, "utf8"))[slot][seconds];
  const over = Date.now() >= end * 1000;
  return { gone: gone && !over, end: over ? end + seconds : end, used: over ? 0 : used };
};

export function serveUsage(port) {""")
    edit("usage.mjs", "        reset_at: start + seconds,\n", """        reset_at: start + seconds,
        ...((row) => row && { used_percent: row.used, reset_at: row.end })(
          planned(slot, seconds)
        ),
""")
    edit("usage.mjs", "            primary_window: window(18000),", "            primary_window: planned(slot, 18000)?.gone ? null : window(18000),")
    # Which account a request reached.
    edit("usage.mjs", "          appendFileSync(`${state}/turns`, \"1\");\n",
         "          appendFileSync(`${state}/turns`, \"1\");\n          appendFileSync(`${state}/turns-${slot}`, \"1\");\n")
if mode in ("early-warning", "stale"):
    module = mode.replace("-", "_")
    edit("check.py", "HOST_MODES = {", f'HOST_MODES = {{\n    "--build-{mode}": "--host-{mode}",')
    edit("check.py", '    if mode == "--grace":', f'''    if mode == "--host-{mode}":
        import {module}
        {module}.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
    elif mode == "--grace":''')

if mode == "claude":
    include("claude_pool.py", "operator_check.py", "isolated_client.py", "cases.py", "member_client.py")
    edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-claude": "--host-claude",')
    edit("check.py", '    if mode == "--grace":', '''    if mode == "--host-claude":
        import claude_pool
        claude_pool.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
    elif mode == "--grace":''')
    alone = "restsHeader" in Path("examples/cliproxy/execute.go").read_text()
    print("The proxy rests a spent family", "alone" if alone else "with its whole account")
    edit("claude_pool.py", "@ALONE@", "yes" if alone else "no")
    edit("operator_check.py", "def run_client(host, name, key):", "def run_client(host, name, key, model):")
    edit("operator_check.py", '"-IBS", script, name],', '"-IBS", script, name, model],')
    edit("isolated_client.py", "name, = sys.argv[1:]", "name, model = sys.argv[1:]")
    edit("isolated_client.py", '["./claude", "--model", "gpt-5",', '["./claude", "--model", model,')
    edit("fixtures.py", "subjectAltName=DNS:chatgpt.com", "subjectAltName=DNS:chatgpt.com,DNS:api.anthropic.com")
    edit("records.mjs", "Buffer.from(`v1:codex:${slot}`)", 'Buffer.from(`v1:${slot === "a2" ? "claude" : "codex"}:${slot}`)')
    edit("records.mjs", "    Subject: slot,", '''    Subject: slot === "a2" ? "00000000-0000-4000-8000-0000000000a2" : slot,
    ...(slot === "a2" && {
      Organization: "00000000-0000-4000-8000-0000000000b2",
    }),''')
    # The stand-in route also ends connections to Claude's host, with its own answers.
    edit("usage.mjs", '''const connect = Buffer.concat([
  Buffer.from([5, 1, 0, 3, host.length]),
  Buffer.from(host),
  Buffer.from([1, 187]),
]);''', '''const claude = "api.anthropic.com";
const to = (name) =>
  Buffer.concat([
    Buffer.from([5, 1, 0, 3, name.length]),
    Buffer.from(name),
    Buffer.from([1, 187]),
  ]);
const week = Math.floor(Date.now() / 1000) + 604_800;
// Until its end one family's week is spent, on the page and for its requests.
const spentWeek = () => {
  const file = `${state}/claude-spent`;
  if (!existsSync(file)) return;
  const spent = JSON.parse(readFileSync(file, "utf8"));
  return Date.now() < spent.end * 1000 ? spent : undefined;
};
// Every answer names the limits it used, with the figures from before it. This plan has no five hours, and nobody has seen
// a header with the week of Opus or Sonnet. A refusal names that one as its claim.
const claudeHeaders = (refused) => {
  const name = (field) => `anthropic-ratelimit-unified-${field}`;
  return {
    [name("status")]: refused ? "rejected" : "allowed",
    [name("7d-status")]: "allowed",
    [name("7d-utilization")]: "0.1",
    [name("7d-reset")]: String(week),
    [name("overage-status")]: "rejected",
    [name("overage-disabled-reason")]: "org_level_disabled",
    ...(refused && {
      [name("representative-claim")]: `seven_day_${refused.family}`,
      [name("reset")]: String(refused.end),
      "retry-after": String(
        refused.rest ?? refused.end - Math.floor(Date.now() / 1000)
      ),
    }),
  };
};
const answerClaude = (request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const path = request.url.split("?")[0];
    if (request.method === "GET" && path === "/api/oauth/usage") {
      const spent = spentWeek();
      const limit = (name) => ({
        utilization: name && spent?.family === name ? 100 : 10,
        resets_at: new Date(
          (name && spent?.family === name ? spent.end : week) * 1000
        ).toISOString(),
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          five_hour: null,
          seven_day: limit(null),
          seven_day_opus: limit("opus"),
          seven_day_sonnet: limit("sonnet"),
          extra_usage: { is_enabled: false },
        })
      );
      return;
    }
    if (request.method !== "POST" || path !== "/v1/messages") {
      response.writeHead(404).end();
      return;
    }
    const { model } = JSON.parse(Buffer.concat(chunks).toString());
    const spent = spentWeek();
    if (spent && model.includes(spent.family)) {
      appendFileSync(`${state}/claude-refused`, `${model}\\n`);
      response.writeHead(429, {
        ...claudeHeaders(spent),
        "content-type": "application/json",
      });
      response.end(
        JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "made up" } })
      );
      return;
    }
    appendFileSync(`${state}/turns`, "1");
    appendFileSync(`${state}/claude-models`, `${model}\\n`);
    response.writeHead(200, {
      ...claudeHeaders(),
      "content-type": "text/event-stream",
    });
    for (const event of [
      { type: "message_start", message: { type: "message", id: "m", model, role: "assistant", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 3, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ab" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
      { type: "message_stop" },
    ]) {
      response.write(`event: ${event.type}\\ndata: ${JSON.stringify(event)}\\n\\n`);
    }
    response.end();
  });
};''')
    edit("usage.mjs", '''      const slot = request.headers["chatgpt-account-id"];
''', '''      if (request.headers.host === claude) {
        answerClaude(request, response);
        return;
      }
      const slot = request.headers["chatgpt-account-id"];
''')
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
        if (!bytes.equals(to(host)) && !bytes.equals(to(claude))) {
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
    edit("usage.mjs", '''            primary_window: window(18000),
            ...(complete && { secondary_window: window(604800) }),''', '''            primary_window: null,
            secondary_window: window(604800),''')

if mode == "administrator":
    include("cases.py", "everything.py", "checks.py", "operator_check.py", "member_client.py", "member_session.py",
            "made_up_browser.py", "administrator.py")
    edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-administrator": "--host-administrator",')
    edit("check.py", '    if mode == "--grace":', '''    if mode == "--host-administrator":
        import administrator
        administrator.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
    elif mode == "--grace":''')
    # The sign-in service lets a second person in while this file is there.
    edit("issuer.mjs", 'import { readFileSync } from "node:fs";', 'import { existsSync, readFileSync } from "node:fs";')
    edit("issuer.mjs", '    sub: "proof-member",', '    sub: existsSync(`${process.argv[2]}.second`) ? "proof-second" : "proof-member",')
    # The second account starts as the guide makes a new one: a record that says empty.
    edit("records.mjs", "writeFileSync(output, JSON.stringify(records)", 'records["ref-a2"] = "empty";\nwriteFileSync(output, JSON.stringify(records)')

if mode in ("weeks", "weeks-stop", "signed-out-hour"):
    # A newer word of the pool's client, so that a failure is named.
    edit("inside_panels.mjs", '  "TIMEOUT",\n', '  "TIMEOUT",\n  "answer_unwritten",\n')

if mode == "weeks":
    # The installed release's own code writes the four weeks, from the same data. The workflow unpacks it and puts weeks.mjs there.
    edit("seeded_weeks.py", 'cwd=source.resolve().parents[5] / "workers/pools"', 'cwd="/opt/second/release/workers/pools"')

if mode == "signed-out-hour":
    # One account was signed out for an hour in the night of the day that loses its quarter, so nobody used it.
    out = "end - 2 * 1440 * 60_000 + 2 * 3_600_000", "end - 2 * 1440 * 60_000 + 3 * 3_600_000"
    edit("seed_weeks.mjs", '      status: "connected",\n', f"""      status:
        account === "a2" && at >= {out[0]} && at < {out[1]}
          ? "disconnected"
          : "connected",
""")
    edit("seed_weeks.mjs", "  assert.equal(row.readings, 40_320);\n", f"""  assert.equal(row.readings, 40_320);
  // Two accounts with two limits store 14 numbers, and 8 while one of them is out.
  const [out] = yield* sql`SELECT count(*)::int AS minutes FROM watch_readings
    WHERE at_ms >= ${{{out[0]}}}
      AND at_ms < ${{{out[1]}}}
      AND jsonb_array_length(payload::jsonb->'values') = 8`;
  assert.equal(out.minutes, 60);
""")
    # The sign-out alone already leaves only a bound, before any quarter is taken away.
    edit("seeded_weeks.py", 'panels(task, project, token, release, cluster, "complete")', 'panels(task, project, token, release, cluster, "damaged")')
    edit("seeded_weeks.py", 'panels(active, successor, generation, release, cluster, "complete", run_root=task)',
         'panels(active, successor, generation, release, cluster, "damaged", run_root=task)')

if mode == "weeks-stop":
    include("cases.py", "weeks_stop.py")
    edit("inside.py", "            seeded_weeks.exercise(host, tasks, candidate, one, cluster, supervise, wait_ready, cutoff)",
         """            import weeks_stop
            weeks_stop.exercise(host, tasks, candidate, one, cluster, supervise, wait_ready, cutoff)""")
    # Day ten of 28 at 03:00 UTC, away from every debit.
    edit("seed_weeks.mjs", "const loads = debits(start);", """const loads = debits(start);
const stop = start + 10 * 86_400_000 + 3 * 3_600_000;""")
    edit("seed_weeks.mjs", "    // No claim that these aggregate turns establish individual witnesses.",
         "    if (bucket === stop) continue;\n    // No claim that these aggregate turns establish individual witnesses.")
    edit("seed_weeks.mjs", "    const capabilities = routes.map(", "    if (at >= stop + 120_000 && at < stop + 360_000) continue;\n    const capabilities = routes.map(")
    edit("seed_weeks.mjs", "40_320", "40_316")
    edit("seeded_weeks.py", "AND bucket < {cutoff}) = 2688", "AND bucket < {cutoff}) = 2687")
    edit("seeded_weeks.py", '"40320 scheduled readings, 2688 sealed quarters', '"40316 scheduled readings, 2687 sealed quarters')
    edit("inside_panels.py", 'assert mode in ("young", "complete", "damaged")', 'assert mode in ("young", "complete", "damaged", "stopped")')
    # Counted by hand from weeks.mjs. The stop breaks the second week, so the third and fourth are left. In each of them
    # both accounts spend 6 x 925 points of 10,000, together 11,100 of 20,000. The newest week counts what whole percents
    # can hide twice, 2 x 2 x 100: 11,500, which is 57.5 %. So at most 42 % is spare. Three people need
    # 11,100 / 8,000 = 1.4 accounts, six 2.8: at least 2 and 3.
    edit("inside_panels.py", '        "damaged": {"gauges": "bound 43", "forecast": "minimum 2 3"},\n',
         '        "damaged": {"gauges": "bound 43", "forecast": "minimum 2 3"},\n'
         '        "stopped": {"gauges": "bound 42", "forecast": "minimum 2 3"},\n')
    edit("inside_panels.mjs", 'const seeded = mode === "complete" || mode === "damaged";',
         'const stopped = mode === "stopped";\nconst seeded = mode === "complete" || mode === "damaged" || stopped;')
    edit("inside_panels.mjs", "const spare = spareWith(complete ? 2 : 1);", "const spare = spareWith(complete || stopped ? 2 : 1);")
    edit("inside_panels.mjs", "    assert.equal(row.weeks, complete ? 4 : 3);", "    assert.equal(row.weeks, complete ? 4 : stopped ? 2 : 3);")

if mode == "short-pool":
    include("cases.py", "short_pool.py", "seed_short.mjs", "short_weeks.mjs")
    shutil.copyfile(fixtures / "short_usage.mjs", target / "usage.mjs")
    edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-short-pool": "--host-short-pool",')
    edit("check.py", '    if mode == "--grace":', """    if mode == "--host-short-pool":
        import short_pool
        short_pool.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
    elif mode == "--grace":""")
    # Three Claude subscriptions with two models each.
    edit("fixtures.py", """            "provider": "codex",
            "account": account,""", """            "provider": "claude",
            "account": account,""")
    edit("fixtures.py", '"models": [{"model": "gpt-5", "aliases": [], "restriction": None}],',
         '"models": [{"model": name, "aliases": [], "restriction": None} for name in ("claude-opus-5-6", "claude-sonnet-5-6")],')
    edit("fixtures.py", '        for account in ("a1", "a2")\n', '        for account in ("a1", "a2", "a3")\n')
    edit("fixtures.py", '(("a1", "ref-a1"), ("a2", "ref-a2"))', '(("a1", "ref-a1"), ("a2", "ref-a2"), ("a3", "ref-a3"))')
    edit("fixtures.py", '"hosts": ["chatgpt.com"],', '"hosts": ["api.anthropic.com"],')
    edit("fixtures.py", "subjectAltName=DNS:chatgpt.com", "subjectAltName=DNS:api.anthropic.com")
    edit("records.mjs", 'for (const slot of ["a1", "a2"]) {', 'for (const slot of ["a1", "a2", "a3"]) {')
    edit("records.mjs", "Buffer.from(`v1:codex:${slot}`)", "Buffer.from(`v1:claude:${slot}`)")
    edit("records.mjs", '    Access: "fixture",', "    Access: `fixture-${slot}`,")
    edit("records.mjs", '    Refresh: "fixture",', "    Refresh: `fixture-${slot}`,")
    edit("records.mjs", "    Subject: slot,", """    Subject: `00000000-0000-4000-8000-0000000000${slot}`,
    Organization: `00000000-0000-4000-8000-0000000001${slot}`,""")
    # Only the dial and the forecast, asked as the page asks and printed as they come. They hold made-up figures alone.
    edit("inside_panels.mjs", "const complete = mode === \"complete\";", """const complete = mode === "complete";
const look = mode === "look";
const asked = [
  [
    contracts.teamGauges,
    {
      accounts: true,
      apart: true,
      bounds: true,
      gaps: true,
      largeRequests: true,
      live: true,
      severalRequests: true,
      speed: true,
      subscriptions: true,
    },
  ],
  [
    contracts.teamForecast,
    {
      apart: true,
      gaps: true,
      largeRequests: true,
      minimumAccounts: true,
      severalRequests: true,
      singleAddition: true,
      teamSizes: [3],
    },
  ],
];
const orNull = (value) => value ?? null;
const plain = (spec, result) => {
  if (spec === contracts.teamGauges) {
    assert.equal(result.providers.length, 1);
    const [row] = result.providers;
    return {
      state: row.state,
      spare: orNull(row.sparePercent),
      more: orNull(row.additional),
      moreAtZero: orNull(row.additionalAtZero),
      atMost: orNull(row.upperBound),
      accounts: orNull(row.accounts),
      reason: orNull(row.reason),
    };
  }
  return result.stages.map(({ headcount, providers: [row] }) => ({
    people: headcount,
    quality: row.quality,
    required: row.required,
    additional: row.additional,
    least: orNull(row.minimumAccounts),
    reason: row.reason,
    paid: row.paid,
    healthy: row.healthy,
  }));
};""")
    edit("inside_panels.mjs", "    : reads) {", "    : look\n      ? asked\n      : reads) {")
    edit("inside_panels.mjs", "      process.stdout.write(`PANEL ${name} ${checked(spec, answer.value)}\\n`);", """      if (look) {
        process.stdout.write(
          `LOOK ${name} ${JSON.stringify(plain(spec, answer.value))}\\n`
        );
        continue;
      }
      process.stdout.write(`PANEL ${name} ${checked(spec, answer.value)}\\n`);""")
    edit("browser.mjs", "  async mark() {", """  async dial(tone) {
    // "short" is the red one. "none" is no dial at all, once the panel has an answer.
    const panel = page.locator('[data-gateway-team="gauges"]').first();
    await panel.locator(".pool-gauge").first().waitFor({ timeout: WAIT });
    const drawn = panel.locator("svg[data-tone]");
    if (tone === "none") return (await drawn.count()) === 0;
    await panel
      .locator(`svg[data-tone="${tone}"]`)
      .first()
      .waitFor({ timeout: WAIT });
    return (await drawn.count()) === 1;
  },
  async again() {
    // The forecast is read when somebody asks for it, and not again by itself.
    await page.reload();
    await page
      .locator('[data-gateway-team="forecast"]')
      .first()
      .waitFor({ timeout: WAIT });
    return true;
  },
  async plan(people) {
    const panel = page.locator('[data-gateway-team="forecast"]').first();
    await panel
      .getByRole("button", { name: "Show forecast" })
      .click({ timeout: WAIT });
    const field = panel.getByLabel("Plan for more people");
    await field.fill(people, { timeout: WAIT });
    await panel
      .getByRole("button", { name: "Plan", exact: true })
      .click({ timeout: WAIT });
    return true;
  },
  async says(line) {
    const [name, ...words] = line.split(" ");
    const panel = page.locator(`[data-gateway-team="${name}"]`).first();
    const end = performance.now() + 150_000;
    while (performance.now() < end) {
      if ((await shown(panel)).includes(words.join(" "))) return true;
      // The planner reads one forecast at a time. A person would press this.
      const retry = panel.getByRole("button", { name: "Try again" });
      if ((await retry.count()) > 0)
        await retry
          .first()
          .click({ timeout: 2000 })
          .catch(() => {});
      await delay(1000);
    }
    await page.screenshot({
      fullPage: true,
      path: `${folder}/failed-says-${name}.png`,
    });
    // Fixed words of the page over made-up data. A figure in them never reaches the log.
    console.log(
      `PANEL failed ${name}: ${(await shown(panel)).replaceAll(/[^A-Za-z:.,’' -]+/gu, "#").slice(0, 160)}`
    );
    return false;
  },
  async lacks(line) {
    const [name, ...words] = line.split(" ");
    const panel = page.locator(`[data-gateway-team="${name}"]`).first();
    return !(await shown(panel)).includes(words.join(" "));
  },
  async mark() {""")
    # The commands come through a pipe in plain letters.
    edit("browser.mjs", "const commands = {\n", """const shown = async (panel) => {
  const text = await panel.evaluate((element) => element.textContent);
  return text
    .replaceAll("≥", ">=")
    .replaceAll("—", "--")
    .replaceAll("·", "|")
    .replaceAll("’", "'");
};

const commands = {
""")

if mode == "fresh":
    include("cases.py", "fresh.py", "failed_look.py")
    edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-fresh": "--host-fresh",')
    edit("check.py", '    if mode == "--grace":', '''    if mode == "--host-fresh":
        import fresh
        fresh.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
    elif mode == "--grace":''')
if mode in ("database", "database-long", "away"):
    include("cases.py", "outages.py")
    edit("check.py", "HOST_MODES = {", f'HOST_MODES = {{\n    "--build-{mode}": "--host-{mode}",')
    edit("check.py", '    if mode == "--grace":', f'''    if mode == "--host-{mode}":
        import outages
        outages.exercise("{mode}", work, host, tasks, install, node_trust, supervise)
    elif mode == "--grace":''')
if mode == "away":
    include("crashes.py", "guide_queries.py")
    # The stand-in route worker says that its line is down while this file is there.
    edit("egress_worker.ts", 'import { registerWorker } from "iii-sdk";', 'import { existsSync } from "node:fs";\n\nimport { registerWorker } from "iii-sdk";')
    edit("egress_worker.ts", "    up: input.route === route,", '    up: input.route === route && !existsSync("/run/pool/state/route-away"),')
    # A message about something outside says since when.
    edit("outside.py", r'r"( First fault: ([a-z]+)\.)?", text))', r'r"( First fault: ([a-z]+)\.)?( Waiting since [0-9: -]{16} UTC\.)?", text))')

if mode == "slack":
    # Say which part of the engine differs before the check stops.
    edit("slack_delivery.py", "        shape = engine_shape(project)\n        assert shape == plain and", """        shape = engine_shape(project)
        print("Engine without the option differs from the earlier release in",
              [name for name in shape if shape[name] != plain[name]])
        assert shape == plain and""")

if mode == "administrator":
    # The made-up provider also exchanges the code of a sign-in.
    edit("fixtures.py", "subjectAltName=DNS:chatgpt.com", "subjectAltName=DNS:chatgpt.com,DNS:auth.openai.com")
    edit("usage.mjs", '''const connect = Buffer.concat([
  Buffer.from([5, 1, 0, 3, host.length]),
  Buffer.from(host),
  Buffer.from([1, 187]),
]);''', '''const signIn = "auth.openai.com";
const to = (name) =>
  Buffer.concat([
    Buffer.from([5, 1, 0, 3, name.length]),
    Buffer.from(name),
    Buffer.from([1, 187]),
  ]);
const exchange = (request, response) => {
  let form = "";
  request.on("data", (chunk) => {
    form += chunk;
  });
  request.on("end", () => {
    const asked = new URLSearchParams(form);
    if (
      request.method !== "POST" ||
      request.url !== "/oauth/token" ||
      asked.get("grant_type") !== "authorization_code" ||
      asked.get("code") !== "made-up-code" ||
      !asked.get("code_verifier")
    ) {
      response.writeHead(400).end();
      return;
    }
    appendFileSync(`${state}/sign-ins`, "1");
    const claims = Buffer.from(
      JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "a2" } })
    ).toString("base64url");
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        access_token: "made-up-access",
        refresh_token: "made-up-refresh",
        expires_in: 864_000,
        id_token: `e30.${claims}.made-up`,
      })
    );
  });
};''')
    edit("usage.mjs", '''      const slot = request.headers["chatgpt-account-id"];
''', '''      if (request.headers.host === signIn) {
        exchange(request, response);
        return;
      }
      const slot = request.headers["chatgpt-account-id"];
''')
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

if mode == "operator":
    include("settings.sh", "operator_check.py", "isolated_client.py", "cases.py", "member_client.py",
            "member_session.py")
    edit("inside.py", '    trace_checks.call(engine["Id"], "configuration::set", {"id": "gateway", "value": value, "flush": True})',
         '''    subprocess.run(["bash", Path(__file__).with_name("settings.sh")],
                   env={**os.environ, "ENGINE_ID": engine["Id"]}, capture_output=True, check=True, timeout=50)
    print("Operator settings script completed and confirmed the new entry")''')
    edit("inside.py", "        scenarios(host, tasks, candidate, one, cluster, supervise, wait_ready, rollback, check)",
         """        import operator_check
        operator_check.exercise(host, tasks, candidate, one, cluster, supervise, wait_ready)""")
if mode in ("operator", "administrator"):
    # Reuse the proxy's synthetic streaming response for both client protocols.
    import json
    import re
    source = Path("examples/cliproxy/stream_test.go").read_text()
    frames = [json.loads(row) for row in re.findall(r'`(\{"type":"response\.[^`]+)`', source)]
    assert len(frames) == 8 and frames[-1]["type"] == "response.completed"
    frames[-1]["response"]["output"] = [frames[-2]["item"]]
    stream = "".join("data: " + json.dumps(frame, separators=(",", ":")) + "\n\n" for frame in frames)
    usage = (target / "usage.mjs").read_text()
    start = usage.index("          response.end(\n            'data: ")
    stop = usage.index("          );", start) + len("          );")
    edit("usage.mjs", usage[start:stop], "          response.end(" + json.dumps(stream) + ");")

if mode == "restarts":
    include("guide_unpack.py")
    edit("installation.py", '    manifest = json.loads((release / "release.json").read_bytes())\n', """    if step == 2:
        import guide_unpack
        release = guide_unpack.exercise(archive, digest, release)
    manifest = json.loads((release / "release.json").read_bytes())
""")
    # Each archive is built twice, and both have to hold the same.
    include("archive_repro.py")
    edit("build.py", '    (work / "approved.json").write_text(json.dumps(approved))',
         '''    (work / "approved.json").write_text(json.dumps(approved))
    import archive_repro
    archive_repro.exercise(work, approved, backend, sys.modules[__name__], archive_gateway)''')

if mode == "exit-82":
    include("cases.py", "exit82.py")
    edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-exit-82": "--host-exit-82",')
    edit("check.py", '    if mode == "--grace":', '''    if mode == "--host-exit-82":
        import exit82
        exit82.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
    elif mode == "--grace":''')

if mode in ("exit-82-candidate", "exit-82-earlier"):
    who = mode.removeprefix("exit-82-")
    include("cases.py", "exit82.py", "quarter82.py")
    edit("check.py", "HOST_MODES = {", f'HOST_MODES = {{\n    "--build-{mode}": "--host-{mode}",')
    edit("check.py", '    if mode == "--grace":', f'''    if mode == "--host-{mode}":
        import quarter82
        quarter82.exercise(work, host, tasks, install, node_trust, supervise, "{who}")
    elif mode == "--grace":''')
