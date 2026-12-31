"""Assemble the disposable driver for the pool of fourteen. The release's own sources come from git archive, unchanged."""
from pathlib import Path
import shutil
import sys

fixtures = Path(__file__).resolve().parent
sys.path.insert(0, str(fixtures))
import store_jobs

tests = Path("examples/pool-runtime/managed/tests")
target = tests / "build"


def edit(name, anchor, replacement):
    path = target / name
    text = path.read_text()
    assert text.count(anchor) == 1, (name, "unexpected fixture version")
    path.write_text(text.replace(anchor, replacement))


shutil.copytree(tests / "release_linux", target)
for path in fixtures.iterdir():
    if path.suffix in (".py", ".sh", ".mjs", ".js", ".json") and path.name not in (Path(__file__).name, "provider.mjs"):
        assert not (target / path.name).exists(), path.name
        shutil.copyfile(path, target / path.name)
# The made-up providers take the place of the release's own, under its name.
shutil.copyfile(fixtures / "provider.mjs", target / "usage.mjs")
# Regular captures are counted against the minutes in which a writer ran. The same file in every driver.
with (target / "database.py").open("a") as file:
    file.write("\n\nimport captures  # noqa: E402\n\nprovision = captures.counted(provision)\n")
# The guide's restart by hand stops at a Docker command that still runs. Then the log says which one.
edit("outside.py", 'print("Manual restart steps failed with", result.returncode)', """print("Manual restart steps failed with", result.returncode, [
            line[:200] for line in result.stdout.decode(errors="replace").splitlines() if line.startswith("Still running")])""")
# A command that ends otherwise than expected says why.
wire = (target / "gateway_wire.py").read_text()
says = 'print("CLI result mismatch, exit", result.returncode)'
assert wire.count(says) == 1, "gateway_wire.py: unexpected fixture version"
(target / "gateway_wire.py").write_text(wire.replace(says, 'import cli_says\n            print("CLI result mismatch, exit", result.returncode, "| it said:", cli_says.words(result), flush=True)'))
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
edit("build.py", '            shutil.copytree(Path.cwd() / "workers" / backend, source / "workers" / backend)\n',
     "            made_up_store.pack(source, run)\n")
edit("build.py", "engine_release._compose(backend, None)", "engine_release._compose(backend, made_up_store.VAULT)")
edit("build.py", '"--backend", backend, *beside,', '"--backend", backend, "--vault", made_up_store.VAULT, *beside,')
edit("check.py", "HOST_MODES = {", "import store_jobs\nHOST_MODES = {\n    **store_jobs.modes(),")
edit("check.py", '    if mode == "--grace":', '''    if mode.startswith(store_jobs.HOST):
        store_jobs.run(mode, work, host, tasks, install, node_trust)
    elif mode == "--grace":''')
