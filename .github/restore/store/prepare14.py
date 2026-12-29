"""Assemble the disposable driver for the pool of fourteen. The release's own sources come from git archive, unchanged."""
import shutil
from pathlib import Path

fixtures = Path(__file__).resolve().parent
tests = Path("examples/pool-runtime/managed/tests")
target = tests / "build"
JOBS = ("size", "load", "hour", "start", "limited", "unreachable", "silent", "refused", "commit", "fresh", "burst")


def edit(name, anchor, replacement):
    path = target / name
    text = path.read_text()
    assert text.count(anchor) == 1, (name, "unexpected fixture version")
    path.write_text(text.replace(anchor, replacement))


shutil.copytree(tests / "release_linux", target)
# Regular captures are counted against the minutes in which a writer ran. The same file in every driver.
shutil.copyfile(fixtures / "captures.py", target / "captures.py")
with (target / "database.py").open("a") as file:
    file.write("\n\nimport captures  # noqa: E402\n\nprovision = captures.counted(provision)\n")
# The guide's restart by hand stops at a Docker command that still runs. Then the log says which one.
edit("outside.py", 'print("Manual restart steps failed with", result.returncode)', """print("Manual restart steps failed with", result.returncode, [
            line[:200] for line in result.stdout.decode(errors="replace").splitlines() if line.startswith("Still running")])""")
# A command that ends otherwise than expected says why.
shutil.copyfile(fixtures / "cli_says.py", target / "cli_says.py")
wire = (target / "gateway_wire.py").read_text()
says = 'print("CLI result mismatch, exit", result.returncode)'
assert wire.count(says) == 1, "gateway_wire.py: unexpected fixture version"
(target / "gateway_wire.py").write_text(wire.replace(says, 'import cli_says\n            print("CLI result mismatch, exit", result.returncode, "| it said:", cli_says.words(result), flush=True)'))
for name in ("cases.py", "pool14.py", "docker_notes.sh", "made_up_store.py"):
    shutil.copyfile(fixtures / name, target / name)
# Their imports count from the assembled driver, so here they only lie ready.
scripts = fixtures.parent
for name in ("made_up_sdk.js", "records14.mjs", "commands14.mjs", "panels14.mjs", "seed14.mjs", "pool14.mjs",
             "age14.mjs"):
    shutil.copyfile(scripts / name, target / name)
shutil.copyfile(scripts / "provider.mjs", target / "usage.mjs")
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
edit("egress_worker.ts", 'import { registerWorker } from "iii-sdk";', """import { existsSync, readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

import { registerWorker } from "iii-sdk";""")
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
        elif job == "load":
            import store_load
            store_load.exercise(work, host, tasks, install, node_trust)
        elif job == "burst":
            import store_burst
            store_burst.exercise(work, host, tasks, install, node_trust)
        elif job == "fresh":
            import store_fresh
            store_fresh.exercise(work, host, tasks, install, node_trust)
        elif job == "commit":
            import store_commit
            store_commit.exercise(work, host, tasks, install, node_trust)
        elif job == "start":
            import store_start
            store_start.exercise(work, host, tasks, install, node_trust)
        else:
            import store_states
            store_states.exercise(work, host, tasks, install, node_trust, job)
    elif mode == "--grace":''')
