"""Assemble the disposable driver for the pool of fourteen. The release's own sources come from git archive, unchanged."""
import os
import shutil
from pathlib import Path

fixtures = Path(__file__).resolve().parent
tests = Path("examples/pool-runtime/managed/tests")
target = tests / "build"
JOBS = ("waits", "dial", "size", "load", "hour", "start", "slow", "limited", "ended", "endedwrites", "endedreplaced", "unreachable", "silent", "late30", "late60", "paced", "away", "refused", "commit", "fresh", "burst",
        "first", "held", "patient", "steady", "agents", "low", "lowlong", "signedout")


def edit(name, anchor, replacement):
    path = target / name
    text = path.read_text()
    assert text.count(anchor) == 1, (name, "unexpected fixture version")
    path.write_text(text.replace(anchor, replacement))


shutil.copytree(tests / "release_linux", target)
if os.environ.get("LATER_SHA", "").startswith("54bd6cc562"):
    # The first release is only the "before" of what the second one judges.
    (target / "only-before").touch()
if "readBeside" not in Path("workers/gateway/src/proxy/vault-records.ts").read_text():
    # Without the fix for D288 a slow store closes the pool for seconds when all accounts are due: a known limit.
    (target / "closes-when-due").touch()
for name in ("cases.py", "pool14.py", "store_states.py", "store_start.py", "store_size.py", "store_dial.py", "store_waits.py", "store_commit.py", "store_load.py", "store_fresh.py", "store_first.py", "store_burst.py", "store_agents.py", "store_low.py", "real_client.py", "docker_notes.sh", "made_up_store.py"):
    shutil.copyfile(fixtures / name, target / name)
# Their imports count from the assembled driver, so here they are only templates.
for name in ("made_up_sdk.js", "records14.mjs", "commands14.mjs", "panels14.mjs", "seed14.mjs", "pool14.mjs",
             "age14.mjs"):
    shutil.copyfile(fixtures / (name + ".in"), target / name)
shutil.copyfile(fixtures / "provider.mjs.in", target / "usage.mjs")
# More than one person: the sign-in service answers for whoever the test names, and the directory knows them.
edit("issuer.mjs", 'import { readFileSync } from "node:fs";', 'import { existsSync, readFileSync } from "node:fs";')
edit("issuer.mjs", '    sub: "proof-member",', """    sub: existsSync(`${process.argv[2]}.who`)
      ? readFileSync(`${process.argv[2]}.who`, "utf8")
      : "proof-member",""")
edit("client.mjs", '  for (const externalId of ["proof-second", "proof-third"]) {', """  const people =
    cfg.seeded === true
      ? ["proof-second", "proof-third"]
      : Array.from({ length: cfg.seeded }, (_none, i) => `proof-person-${i + 2}`);
  for (const externalId of people) {""")
# Filling the directory needs no socket. Its container must not touch the pool's volume: the supervisor closes the
# Gateway when it meets a container there that is not its own, and that once looked like a pool that ended by itself.
edit("client.mjs", 'const dir = statSync("/run/managed");', 'if (!cfg.directoryOnly) {\nconst dir = statSync("/run/managed");')
edit("client.mjs", '  "managed socket mount is writable"\n);', '  "managed socket mount is writable"\n);\n}')
edit("routes.py", """          "--mount", f"type=volume,source={project}_managed-socket,target=/run/managed,readonly",
""", """          *([] if directory_only else ["--mount",
                                       f"type=volume,source={project}_managed-socket,target=/run/managed,readonly"]),
""")
# The proof of the office route takes as long as the test says.
edit("egress_worker.ts", 'import { registerWorker } from "iii-sdk";', """import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

import { registerWorker } from "iii-sdk";

// When the pool asked for the line, kept in memory and written once a second, so that counting costs nothing.
const asked: number[] = [];
if (existsSync("/run/pool/state/route-ms")) {
  setInterval(() => {
    if (asked.length > 0) {
      appendFileSync("/run/pool/state/route-asked", `${asked.splice(0).join("\\n")}\\n`);
    }
  }, 1000);
}""")
edit("egress_worker.ts", """  "tailscale::egress::status",
  async (input: { route?: unknown }) => ({""", """  "tailscale::egress::status",
  async (input: { route?: unknown }) => ({
    ...(asked.push(Date.now()) && {}),""")
edit("egress_worker.ts", """  "tailscale::egress::verify",
  async (input: { route?: unknown }) => ({
    ok: input.route === route,""", """  "tailscale::egress::verify",
  async (input: { route?: unknown }) => ({
    ...(await pause(
      existsSync("/run/pool/state/route-ms")
        ? Number(readFileSync("/run/pool/state/route-ms", "utf8"))
        : 0,
      {}
    )),
    ok: input.route === route,""")
edit("build.py", "import offline_stock\n", "import made_up_store\nimport offline_stock\n")
edit("build.py", "backend = fixtures.build(work)", "backend = made_up_store.build(work)")
edit("build.py", "source = export_source(work, number, pin)\n",
     "source = export_source(work, number, pin)\n            made_up_store.waiting(source)\n")
edit("build.py", '            shutil.copytree(Path.cwd() / "workers" / backend, source / "workers" / backend)\n',
     "            made_up_store.pack(source, run)\n")
edit("build.py", "engine_release._compose(backend, None)", "engine_release._compose(backend, made_up_store.VAULT)")
edit("build.py", '"--backend", backend, *beside,', '"--backend", backend, "--vault", made_up_store.VAULT, *beside,')
edit("check.py", "HOST_MODES = {", "HOST_MODES = {\n" + "".join(
    f'    "--build-store-{job}": "--host-store-{job}",\n' for job in JOBS))
edit("check.py", '    if mode == "--grace":', '''    if mode.startswith("--host-store-"):
        job = mode.rsplit("-", 1)[1]
        if job in ("size", "hour"):
            import store_size
            getattr(store_size, job)(work, host, tasks, install, node_trust)
        elif job == "signedout":
            import store_size
            store_size.size(work, host, tasks, install, node_trust, away=True)
        elif job == "waits":
            import store_waits
            store_waits.exercise(work, host, tasks, install, node_trust)
        elif job == "dial":
            import store_dial
            store_dial.exercise(work, host, tasks, install, node_trust)
        elif job == "load":
            import store_load
            store_load.exercise(work, host, tasks, install, node_trust)
        elif job in ("low", "lowlong"):
            import store_low
            store_low.exercise(work, host, tasks, install, node_trust, job)
        elif job == "agents":
            import store_agents
            store_agents.exercise(work, host, tasks, install, node_trust)
        elif job == "steady":
            import store_burst
            store_burst.steady_load(work, host, tasks, install, node_trust)
        elif job in ("burst", "patient"):
            import store_burst
            store_burst.exercise(work, host, tasks, install, node_trust, job)
        elif job == "fresh":
            import store_fresh
            store_fresh.exercise(work, host, tasks, install, node_trust)
        elif job in ("first", "held"):
            import store_first
            store_first.exercise(work, host, tasks, install, node_trust, job)
        elif job == "commit":
            import store_commit
            store_commit.exercise(work, host, tasks, install, node_trust)
        elif job in ("ended", "endedwrites", "endedreplaced"):
            import store_states
            store_states.ended(work, host, tasks, install, node_trust, job=job)
        elif job in ("start", "slow"):
            import store_start
            store_start.exercise(work, host, tasks, install, node_trust, 
                                 only_slow=(400, 1000, 2000) if job == "slow" else ())
        else:
            import store_states
            store_states.exercise(work, host, tasks, install, node_trust,
                                  "unreachable" if job == "away" else job, aged=job == "away")
    elif mode == "--grace":''')
