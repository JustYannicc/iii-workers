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
assert mode in ("seats", "paid", "ports", "stops", "operator", "archive", "everything", "checks", "claude", "weeks-stop", "short-pool", "signed-out", "administrator", "weeks", "slack", "database", "database-long", "crashes", "crashes-rest", "drain", "away", "fresh", "gateway", "watch-81", "watch-82",
                "restarts", "supervised", "console", "provisioning", "first-start", "outside-engine", "outside-proxy", "outside-supervisor")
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
        edit("client.mjs", anchor, anchor + (fixtures / "turn.mjs.in").read_text())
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

if "rules.is_file()" not in (target / "renewals.py").read_text():
    # Until the repository has its own correction (#1771). Every mode that runs the release's own upgrade check needs this, not only `restarts`: `archive` does too.
    # The oldest release this job upgrades from has no outside reader yet, so there is no such file to ask.
    edit("renewals.py", '    found = "UNLISTED_MS" in (release / "managed/reader_rules.py").read_text(encoding="utf-8")\n',
         '    rules = release / "managed/reader_rules.py"\n'
         '    found = rules.is_file() and "UNLISTED_MS" in rules.read_text(encoding="utf-8")\n')
    # The first scheduled inventory of a writer comes at second 35. A pool that is ready after it has none to count from yet.
    edit("renewals.py", "    phase = time.time() % 60\n", """    end = time.monotonic() + 80
    while True:
        try:
            inventories()
            break
        except ValueError:
            assert time.monotonic() < end, "The writer finished no scheduled inventory"
            time.sleep(1)
    phase = time.time() % 60
""")

if mode in ("crashes", "crashes-rest"):
    include("cases.py", "outages.py", "crashes.py")
    # Until the release gives a missing helper some time, a crash that the supervisor sees ends the pool. Then only say so.
    old = 'require(registered, "lost worker registration", "registration_missing")' in Path("examples/pool-runtime/managed/serving.py").read_text()
    # What was left open on 26 December: these three could not start in the first run.
    only = ("gateway", "pools", "engine") if mode == "crashes-rest" else ()
    edit("check.py", "HOST_MODES = {", f'HOST_MODES = {{\n    "--build-{mode}": "--host-{mode}",')
    edit("check.py", '    if mode == "--grace":', f'''    if mode == "--host-{mode}":
        import crashes
        crashes.exercise({not old}, {only}, work, host, tasks, install, node_trust, supervise)
    elif mode == "--grace":''')

if mode == "gateway":
    # The step before the model retries locks and releases both accounts in the database only, and the pool never hears
    # of that. It may still use the list of accounts it read less than half a second ago. Say what the pool itself
    # answers, since the fault "lost" hides it, and serve every request sent later than that.
    # Before #1686 the pool kept no such list, so there every request has to be served at once.
    keeps = not os.environ["LATER_SHA"].startswith("72bc0f1734")
    edit("gateway_cases.py", '''        """, db="managed")


def models(''', '''        """, db="managed")
        RELEASED[:] = [time.monotonic()]


def models(''')
    edit("gateway_cases.py", "def measured_turn(", f"KEPT_LIST = {0.5 if keeps else 0}\n" + '''RELEASED = []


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
            before = quota(cluster, state)
""")

if mode in ("paid", "checks", "crashes", "crashes-rest", "away", "drain"):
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

if mode == "paid":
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
if mode in ("checks", "paid"):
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
    edit("check.py", '    if mode == "--grace":', '''    if mode in ("--host-checks", "--host-paid"):
        import checks, paid
        (paid if mode == "--host-paid" else checks).exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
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

if mode == "claude":
    include("claude_pool.py", "operator_check.py", "isolated_client.py", "cases.py", "member_client.py")
    edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-claude": "--host-claude",')
    edit("check.py", '    if mode == "--grace":', '''    if mode == "--host-claude":
        import claude_pool
        claude_pool.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
    elif mode == "--grace":''')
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
const answerClaude = (request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const path = request.url.split("?")[0];
    if (request.method === "GET" && path === "/api/oauth/usage") {
      const spent = existsSync(`${state}/claude-spent`)
        ? readFileSync(`${state}/claude-spent`, "utf8")
        : "";
      const limit = (name) => ({
        utilization: spent === name ? 100 : 10,
        resets_at: new Date(week * 1000).toISOString(),
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          five_hour: null,
          seven_day: limit(null),
          seven_day_opus: limit("opus"),
          seven_day_sonnet: limit("sonnet"),
        })
      );
      return;
    }
    if (request.method !== "POST" || path !== "/v1/messages") {
      response.writeHead(404).end();
      return;
    }
    const { model } = JSON.parse(Buffer.concat(chunks).toString());
    appendFileSync(`${state}/turns`, "1");
    appendFileSync(`${state}/claude-models`, `${model}\\n`);
    response.writeHead(200, { "content-type": "text/event-stream" });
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
    edit("inside_panels.py", 'assert mode in ("young", "complete", "damaged")', 'assert mode in ("young", "complete", "damaged", "stopped", "unpriced")')
    edit("inside_panels.py", "ok|learning|waiting|ready", "ok|learning|waiting|bound [0-9]{1,3}|minimum [0-9]{1,3} [0-9]{1,3}|ready")
    edit("inside_panels.py", '    # Balances may wait only until', """    if mode in ("stopped", "unpriced"):
        # Two paid accounts are enough for three people, and the paid count itself is never a minimum.
        figures = {"gauges": "bound 40", "forecast": "minimum 1 3"}
    # Balances may wait only until""")
    # Without a named account nobody knows what one more would be, so only the dial has a fixed answer there.
    edit("inside_panels.py", "    expected = [(name, figures.get", """    if mode == "unpriced":
        figures.update((name, value) for name, value in records if name == "forecast" and value.startswith("minimum "))
    expected = [(name, figures.get""")
    edit("panels.json", '{ "name": "gauges" }', '{ "name": "gauges", "seeded": { "bounds": true } }')
    edit("panels.json", '"seeded": { "teamSizes": [3] }', '"seeded": { "minimumAccounts": true, "teamSizes": [3] }')
    edit("inside_panels.mjs", 'const seeded = mode === "complete" || mode === "damaged";',
         'const stoppedWeek = mode === "stopped" || mode === "unpriced";\nconst seeded = mode === "complete" || mode === "damaged" || stoppedWeek;')
    edit("inside_panels.mjs", '    assert.equal(row.state, complete ? "ready" : "learning");', """    if (stoppedWeek) {
      // Two unbroken weeks are left, so the dial says that its history is limited.
      assert.equal(row.state, "limited");
      assert.equal(row.weeks, 2);
      assert.equal(row.upperBound, true);
      return `bound ${row.sparePercent}`;
    }
    assert.equal(row.state, complete ? "ready" : "learning");""")
    edit("inside_panels.mjs", "  if (spec === contracts.teamForecast) {", """  if (spec === contracts.teamForecast && stoppedWeek) {
    assert.equal(result.enrolled, 3);
    const rows = result.stages.map((stage) => stage.providers[0]);
    assert.ok(rows.every((row) => row.required === null));
    // Without a named account a team that needs more of them gets no number at all.
    assert.ok(rows.every((row) => row.quality === "review" || (mode === "unpriced" && row.quality === "learning")));
    return `minimum ${rows.map((row) => row.minimumAccounts ?? 0).join(" ")}`;
  }
  if (spec === contracts.teamForecast) {""")

if mode == "short-pool":
    include("cases.py", "short_pool.py")
    edit("inside.py", "            seeded_weeks.exercise(host, tasks, candidate, one, cluster, supervise, wait_ready, cutoff)",
         """            import short_pool
            short_pool.exercise(host, tasks, candidate, one, cluster, supervise, wait_ready, cutoff)""")
    # Ten loads a week use up both accounts: one on six days and a second one on four of them.
    edit("weeks.mjs", "      loads.set(start + d * day + (10 + i) * 60 * minute, slot);", """      loads.set(start + d * day + (10 + i) * 60 * minute, slot);
      if (d % 7 < 4) loads.set(start + d * day + (17 + i) * 60 * minute, slot);""")
    edit("seed_weeks.mjs", "assert.equal(loads.size, 48);", "assert.equal(loads.size, 80);")
    # The seed names its data by a fixed path. Take the changed copy.
    edit("seed_weeks.mjs", "tests/release_linux/weeks.mjs", "tests/build/weeks.mjs")
    edit("seeded_weeks.py", "AND bucket < {cutoff}) = 48", "AND bucket < {cutoff}) = 80")
    edit("seeded_weeks.py", "sealed quarters, 48 turns", "sealed quarters, 80 turns")
    edit("seeded_weeks.py", '"priceAsOf": now - 2 * DAY,', '"priceAsOf": None,')
    edit("seeded_weeks.py", '"monthlyUsdPerAccount": 25, "fixedMonthlyUsd": 0', '"monthlyUsdPerAccount": None, "fixedMonthlyUsd": None')
    edit("inside_panels.py", 'assert mode in ("young", "complete", "damaged")', 'assert mode in ("young", "complete", "damaged", "short")')
    edit("inside_panels.py", "ok|learning|waiting|ready", "ok|learning|waiting|short [0-9]{1,3} [0-9]{1,3} [0-9]{1,3}|ready")
    edit("inside_panels.py", "    # Balances may wait only until", """    if mode == "short":
        figures = {"gauges": "short 0 2 1", "forecast": "ready 4 7"}
    # Balances may wait only until""")
    edit("inside_panels.mjs", 'const seeded = mode === "complete" || mode === "damaged";',
         'const short = mode === "short";\nconst seeded = mode === "complete" || mode === "damaged" || short;')
    edit("inside_panels.mjs", '    assert.equal(row.state, complete ? "ready" : "learning");', """    if (short) {
      assert.equal(row.state, "ready");
      return `short ${row.sparePercent} ${row.additional} ${row.additionalAtZero}`;
    }
    assert.equal(row.state, complete ? "ready" : "learning");""")
    edit("inside_panels.mjs", "  if (spec === contracts.teamForecast) {", """  if (spec === contracts.teamForecast && short) {
    assert.equal(result.enrolled, 4);
    const rows = result.stages.map((stage) => stage.providers[0]);
    assert.ok(rows.every((row) => row.quality === "ready" && row.monthlyUsd === null));
    return `ready ${rows.map((row) => row.required).join(" ")}`;
  }
  if (spec === contracts.teamForecast) {""")
    # A red dial names the accounts missing without a reserve, and its details those missing with it.
    edit("browser.mjs", "  async mark() {", """  async dial(figures) {
    const panel = page.locator('[data-gateway-team="gauges"]').first();
    const text = await panel.evaluate((element) => element.textContent);
    return (
      (await panel.locator('[data-tone="short"]').count()) > 0 &&
      figures
        .split(" ")
        .every((more) =>
          new RegExp(`(?<![0-9])${more} more accounts?`, "u").test(text)
        )
    );
  },
  async mark() {""")

if mode == "signed-out":
    include("cases.py", "signed_out.py")
    edit("inside.py", "            seeded_weeks.exercise(host, tasks, candidate, one, cluster, supervise, wait_ready, cutoff)",
         """            import signed_out
            signed_out.exercise(host, tasks, candidate, one, cluster, supervise, wait_ready, cutoff)""")
    # The guide's own list for a Codex account.
    edit("fixtures.py", '"hosts": ["chatgpt.com"],', '"hosts": ["auth.openai.com", "chatgpt.com"],')
    # A person's browser on the provider's page.
    edit("gateway-cli.mjs", "  async openBrowser(open) {\n", """  async openBrowser(open) {
    const page = new URL(open);
    if (page.origin === "https://auth.openai.com") {
      const back = new URL(page.searchParams.get("redirect_uri"));
      back.search = new URLSearchParams({
        code: "made-up-code",
        state: page.searchParams.get("state"),
      }).toString();
      assert.equal((await fetch(back, { redirect: "error" })).status, 200);
      return;
    }
""")
    edit("inside_panels.py", 'assert mode in ("young", "complete", "damaged")', 'assert mode in ("young", "complete", "damaged", "account")')
    edit("inside_panels.py", "ok|learning|waiting|ready", "ok|learning|waiting|row [a-z]+(?: (?:[0-9]{1,4}|none)){3,5}|ready")
    edit("inside_panels.py", "    figures = {", """    if mode == "account":
        assert result.returncode == 0 and [name for name, _ in records] == names
        return records
    figures = {""")
    edit("inside_panels.mjs", 'const seeded = mode === "complete" || mode === "damaged";',
         'const account = mode === "account";\nconst seeded = mode === "complete" || mode === "damaged" || account;\nlet asked = 0;\n'
         'const field = (value) => String(value ?? "none");')
    edit("inside_panels.mjs", "  if (spec === contracts.teamGauges) {", """  if (spec === contracts.teamGauges && account) {
    const [row] = result.providers;
    return ["row", row.state, field(row.signedOut?.out), field(row.signedOut?.of), field(row.sparePercent)].join(" ");
  }
  if (spec === contracts.teamGauges) {""")
    edit("inside_panels.mjs", "  if (spec === contracts.teamForecast) {", """  if (spec === contracts.teamForecast && account) {
    const [row] = result.stages[0].providers;
    const seconds = Math.round((performance.now() - asked) / 1000);
    return ["row", row.quality, ...[row.required, row.paid, row.healthy, row.additional, seconds].map(field)].join(" ");
  }
  if (spec === contracts.teamForecast) {""")
    edit("inside_panels.mjs", "    const name = spec.id.split(\"::\").at(-1);\n", "    const name = spec.id.split(\"::\").at(-1);\n    asked = performance.now();\n")
    if "signedOut" in Path("packages/health-contract/src/gauges.ts").read_text():
        # As the page asks. Without it the answer leaves the reason out.
        edit("panels.json", '{ "name": "gauges" }', '{ "name": "gauges", "input": { "signedOut": true }, "seeded": { "signedOut": true } }')
    edit("browser.mjs", "  async mark() {", """  async again() {
    // The forecast is read when somebody asks for it, and not again by itself.
    await page.reload();
    await page.locator('[data-gateway-team="forecast"]').first().waitFor({ timeout: WAIT });
    return true;
  },
  async says(line) {
    const [name, ...words] = line.split(" ");
    const panel = page.locator(`[data-gateway-team="${name}"]`).first();
    const text = () => panel.evaluate((element) => element.textContent);
    const end = performance.now() + 150_000;
    while (performance.now() < end) {
      if ((await text()).includes(words.join(" "))) return true;
      // What a person clicks: the forecast itself, a failed read once more, and details that are closed.
      const asks = panel.getByRole("button", { name: /^(Show forecast|Try again|Refresh)$/u });
      const closed = panel.locator('button[aria-expanded="false"], details:not([open]) > summary');
      for (const button of [...(await asks.all()), ...(await closed.all())])
        await button.click({ timeout: 2000 }).catch(() => {});
      await delay(1000);
    }
    await page.screenshot({ fullPage: true, path: `${folder}/failed-says-${name}.png` });
    // Fixed words of the page over made-up data. A figure in them never reaches the log.
    console.log(`PANEL failed ${name}: ${(await text()).replaceAll(/[^A-Za-z:.,’' -]+/gu, "#").slice(0, 160)}`);
    return false;
  },
  async lacks(line) {
    const [name, ...words] = line.split(" ");
    const panel = page.locator(`[data-gateway-team="${name}"]`).first();
    return !(await panel.evaluate((element) => element.textContent)).includes(words.join(" "));
  },
  async mark() {""")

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
    edit("outside.py", 'r"( First fault: ([a-z]+)\.)?", text))', 'r"( First fault: ([a-z]+)\.)?( Waiting since [0-9: -]{16} UTC\.)?", text))')

if mode == "slack":
    # Say which part of the engine differs before the check stops.
    edit("slack_delivery.py", "        shape = engine_shape(project)\n        assert shape == plain and", """        shape = engine_shape(project)
        print("Engine without the option differs from the earlier release in",
              [name for name in shape if shape[name] != plain[name]])
        assert shape == plain and""")

if mode == "weeks":
    # The repository's own check of a damaged week is from before the bounds. Ask as the page does.
    edit("inside_panels.py", "ok|learning|waiting|ready", "ok|learning|waiting|bound [0-9]{1,3}|minimum [0-9]{1,3} [0-9]{1,3}|ready")
    edit("inside_panels.py", "    # Balances may wait only until", """    if mode == "damaged":
        figures = {"gauges": "bound 40", "forecast": "minimum 1 3"}
    # Balances may wait only until""")
    edit("panels.json", '{ "name": "gauges" }', '{ "name": "gauges", "seeded": { "bounds": true } }')
    edit("panels.json", '"seeded": { "teamSizes": [3] }', '"seeded": { "minimumAccounts": true, "teamSizes": [3] }')
    edit("inside_panels.mjs", '    assert.equal(row.state, complete ? "ready" : "learning");', """    if (mode === "damaged") {
      assert.equal(row.state, "limited");
      assert.equal(row.weeks, 3);
      assert.equal(row.upperBound, true);
      return `bound ${row.sparePercent}`;
    }
    assert.ok(!("upperBound" in row));
    assert.equal(row.state, complete ? "ready" : "learning");""")
    edit("inside_panels.mjs", "  if (spec === contracts.teamForecast) {", """  if (spec === contracts.teamForecast && mode === "damaged") {
    assert.equal(result.enrolled, 3);
    const rows = result.stages.map((stage) => stage.providers[0]);
    assert.ok(rows.every((row) => row.quality === "review" && row.required === null));
    return `minimum ${rows.map((row) => row.minimumAccounts).join(" ")}`;
  }
  if (spec === contracts.teamForecast) {""")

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
if mode in ("administrator", "signed-out"):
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
console_check = (target / "inside_console.mjs").read_text()
if mode == "console" and "refusedByGateway" in console_check and "caller_unanswered" not in console_check:
    # Only for a main without the repository's own version of this. Since #1643 a connection that never says its name is not called a stranger: Gateway waits three seconds for the
    # engine to name it and then does nothing. That is just as closed. Whoever has a name still has to be refused.
    # And a panel whose caller nobody named has not answered, although the failure looks like one of its own.
    edit("inside_console.mjs", 'const denied = (error) => /\\bdenied\\b/u.test(error?.message ?? "");',
         'const denied = (error) => /\\bdenied\\b/u.test(error?.message ?? "");\n'
         'const nobody = (error) => /\\bcaller_unanswered\\b/u.test(error?.message ?? "");')
    edit("inside_console.mjs", '(error.code === "invocation_failed" && !denied(error));',
         '(error.code === "invocation_failed" && !denied(error) && !nobody(error));')
    edit("inside_console.mjs", "const refusedByGateway = async (session) => {", "const refusedByGateway = async (session, unnamed = false) => {")
    edit("inside_console.mjs", "(frame) => frame.invocation_id === invocation_id && denied(frame.error)",
         "(frame) => frame.invocation_id === invocation_id && (denied(frame.error) || (unnamed && nobody(frame.error)))")
    edit("inside_console.mjs", 'report("page-closed-to-unnamed", await refusedByGateway(silent));',
         'report("page-closed-to-unnamed", await refusedByGateway(silent, true));')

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

if mode in ("archive", "restarts"):
    # `restarts` runs everything `archive` does and more, so the second build of the archive belongs here.
    include("archive_repro.py")
    edit("build.py", '    (work / "approved.json").write_text(json.dumps(approved))',
         '''    (work / "approved.json").write_text(json.dumps(approved))
    import archive_repro
    archive_repro.exercise(work, approved, backend, sys.modules[__name__], archive_gateway)''')

if mode == "seats":
    include("cases.py", "seats.py")
    edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-seats": "--host-seats",')
    edit("check.py", '    if mode == "--grace":', '''    if mode == "--host-seats":
        import seats
        seats.exercise(work, host, tasks, install, node_trust, supervise)
    elif mode == "--grace":''')
    edit("fixtures.py", "subjectAltName=DNS:chatgpt.com", "subjectAltName=DNS:api.anthropic.com")
    # Both slots are Claude subscriptions. The made-up provider tells them apart by their token.
    edit("records.mjs", "Buffer.from(`v1:codex:${slot}`)", "Buffer.from(`v1:claude:${slot}`)")
    edit("records.mjs", '    Access: "fixture",', "    Access: `fixture-${slot}`,")
    edit("records.mjs", "    Subject: slot,", """    Subject: `00000000-0000-4000-8000-0000000000${slot}`,
    Organization: `00000000-0000-4000-8000-0000000001${slot}`,""")
    edit("usage.mjs", 'const host = "chatgpt.com";', 'const host = "api.anthropic.com";')
    edit("usage.mjs", '      const slot = request.headers["chatgpt-account-id"];\n', """      const slot = /^Bearer fixture-(a[12])$/u.exec(request.headers.authorization ?? "")?.[1];
      if (slot) {
        answerClaude(slot, request, response);
        return;
      }
""")
    edit("usage.mjs", "export function serveUsage(port) {", """const answerClaude = (slot, request, response) => {
  const chunks = [];
  const note = (kind) => appendFileSync(`${state}/${kind}-${slot}`, "1");
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const path = request.url.split("?")[0];
    if (request.method === "GET" && path === "/api/oauth/usage") {
      note("readings");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(readFileSync(`${state}/usage-${slot}.json`));
      return;
    }
    if (request.method !== "POST" || path !== "/v1/messages") {
      response.writeHead(404).end();
      return;
    }
    note("asked");
    const refused = `${state}/refuse-${slot}`;
    if (existsSync(refused)) {
      const wait = readFileSync(refused, "utf8");
      response.writeHead(429, {
        "content-type": "application/json",
        ...(wait !== "none" && { "retry-after": wait }),
      });
      response.end(
        JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "made up" } })
      );
      return;
    }
    const { model } = JSON.parse(Buffer.concat(chunks).toString());
    note("served");
    response.writeHead(200, { "content-type": "text/event-stream" });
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
};

export function serveUsage(port) {""")
