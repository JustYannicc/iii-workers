"""Assemble only disposable test drivers for the closed host. The release sources come from git archive."""
from pathlib import Path
import shutil
import sys

fixtures = Path(__file__).resolve().parent
tests = Path("examples/pool-runtime/managed/tests")
target = tests / "build"


def edit(name, *pairs):
    path = target / name
    text = path.read_text()
    for anchor, replacement in pairs:
        assert text.count(anchor) == 1, (name, "unexpected fixture version", anchor[:60])
        text = text.replace(anchor, replacement)
    path.write_text(text)


mode, expected = sys.argv[1:]
assert expected in ("today", "after-fix")
assert mode in ("locked", "without-1", "without-2", "trust", "names")
module = mode.partition("-")[0]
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
for name in ("cases.py", "everything.py", *(("lab.py", "pool.py", "guide.py", "judge.py", "locked.py", "without.py", "follow.py", "names.py")
                                            if mode != "trust" else ("trust.py", "judge.py", "relay.mjs"))):
    shutil.copyfile(fixtures / name, target / name)
edit("check.py",
     ("HOST_MODES = {", f'HOST_MODES = {{\n    "--build-{mode}": "--host-{mode}",'),
     ('    if mode == "--grace":', f'''    if mode == "--host-{mode}":
        import {module}
        {module}.exercise(work, host, tasks, install, node_trust, supervise, wait_ready)
    elif mode == "--grace":'''))

if module == "without":
    edit("without.py", ('PART = "PART"', f'PART = "{mode}"'), ('EXPECT = "EXPECT"', f'EXPECT = "{expected}"'))
if mode == "trust":
    # A base as the guide builds it for a database with a public certificate: no authority of its own.
    edit("Runtime.Dockerfile",
         ("COPY --chmod=0444 test.crt /usr/local/share/ca-certificates/\n", ""),
         ("ENV NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/test.crt\n", ""))
else:
    edit("check.py",
         ("import host_observer\n", "import host_observer\nimport lab\n"),
         ('''            run("openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
                "-subj", "/CN=DisposableCA", "-keyout", ca / "ca.key", "-out", ca / "ca.crt")
''', "            lab.authority(ca)\n"),
         ('with build.local_images(work, pins, offline_backend=host_mode == "--host-restarts"):', "with lab.images(work, pins):"))
    edit("build.py", ('REGISTRY = "127.0.0.1:5057"', 'REGISTRY = "registry.example.org"'))
    # The database is another machine with a name and a port of its own.
    edit("database.py",
         ("    address = docker_ip()\n    port = _port(address)\n", '    address, port, name = "198.51.100.10", 5432, "db.example.org"\n'),
         ('f"subjectAltName=IP:{address},DNS:localhost\\n"', 'f"subjectAltName=IP:{address},DNS:db.example.org\\n"'),
         ('''        _run(["runuser", "-u", "postgres", "--", str(PG_BIN / "pg_ctl"), "-D", str(self.data),
              "-l", str(log)''', '''        _run(["nsenter", "--net=/run/netns/lab", "runuser", "-u", "postgres", "--", str(PG_BIN / "pg_ctl"), "-D", str(self.data),
              "-l", str(log)'''),
         ("{passwords[role]}@{address}:{port}/managed", "{passwords[role]}@{name}:{port}/managed"))
    # So is the sign-in service.
    edit("routes.py",
         ("    gateway = docker_ip()\n", '    gateway = "198.51.100.12"\n'),
         ('''    with socket.socket() as sock:
        sock.bind((gateway, 0))
        port = sock.getsockname()[1]
''', "    port = 443\n"),
         ("subjectAltName=IP:{gateway},IP:127.0.0.1", "subjectAltName=IP:{gateway},IP:127.0.0.1,DNS:login.example.org"),
         ('    origin = f"https://{gateway}:{port}"\n', '    origin = "https://login.example.org"\n'),
         ('subprocess.Popen(["node", str(script), str(config)]', 'subprocess.Popen(["nsenter", "--net=/run/netns/lab", "node", str(script), str(config)]'))
    # The connector needs the bearer. The rehearsal writes it down only together with a container that holds the writer's
    # socket, and a running Gateway closes for good when anybody but itself and the writer holds that.
    edit("routes.py", ("    access.chmod(0o600)\n", """    access.chmod(0o600)
    (probe_dir / "input.json").write_text(json.dumps({"scim": scim}))
    (probe_dir / "input.json").chmod(0o600)
"""))
    # The stand-in for the office route asks for the host's own address as the real program does: directly, by name,
    # with 15 seconds, and "not known" when nobody answers.
    edit("egress_worker.ts",
         ('import { registerWorker } from "iii-sdk";\n', '''import { existsSync, readFileSync } from "node:fs";
import { get } from "node:https";

import { registerWorker } from "iii-sdk";
'''),
         ('const directAddress = "192.0.2.10";\n', '''const away = () => existsSync("/run/pool/state/route-away");
const direct = async () =>
  await new Promise<string | null>((resolve) => {
    get(
      "https://api.ipify.org",
      {
        agent: false,
        ca: readFileSync("/usr/local/share/ca-certificates/test.crt"),
        signal: AbortSignal.timeout(15_000),
      },
      (reply) => {
        let text = "";
        reply.on("data", (part) => {
          text += part;
        });
        reply.on("end", () => resolve(reply.statusCode === 200 ? text : null));
        reply.on("error", () => resolve(null));
      }
    ).on("error", () => resolve(null));
  });
'''),
         ("    direct_address: directAddress,\n", "    direct_address: await direct(),\n"),
         # With the switch the route is down, in the real program's own form.
         ("    exit_node: { name: exit, online: true, in_use: true },\n",
          "    exit_node: { name: exit, online: !away(), in_use: !away() },\n"),
         ("""    reason: null,
    daemon: true,
    locked: true,
    up: input.route === route,
""", """    reason: away() ? "the exit node is offline" : null,
    daemon: true,
    locked: true,
    up: input.route === route && !away(),
"""),
         ("""  async (input: { route?: unknown }) => ({
    ok: input.route === route,
""", """  async (input: { route?: unknown }) => away() ? ({
    ok: false,
    route: input.route === route ? route : null,
    direct_address: null,
    address_seen: null,
    expected_by: null,
    exit_node: exit,
    reason: "the exit node is offline",
  }) : ({
    ok: input.route === route,
"""))
    # The stand-in for the secret store asks its service on the other machine before every answer, and says how it is.
    edit("vault_worker.ts",
         ('import { readFileSync, writeFileSync, renameSync } from "node:fs";\n',
          'import { readFileSync, writeFileSync, renameSync } from "node:fs";\nimport { get } from "node:https";\n'),
         ('''const refused = {
  error:''', '''const reached = async () =>
  await new Promise<boolean>((resolve) => {
    get(
      "https://made-up.1password.com",
      {
        agent: false,
        ca: readFileSync("/usr/local/share/ca-certificates/test.crt"),
        signal: AbortSignal.timeout(8000),
      },
      (reply) => {
        reply.resume();
        reply.on("end", () => resolve(true));
        reply.on("error", () => resolve(false));
      }
    ).on("error", () => resolve(false));
  });
const unavailable = {
  error: {
    code: "ONEPASSWORD_UNAVAILABLE",
    message: "1Password could not be reached, or answered with an error.",
  },
};
worker.registerFunction(
  `${name}::status`,
  async () => {
    const up = await reached();
    return { reachable: up, reason: up ? "ok" : "unreachable" };
  },
  {
    description: "Whether the synthetic store answers.",
    observable: false,
  }
);
const refused = {
  error:'''))
    path = target / "vault_worker.ts"
    text = path.read_text()
    guard = "    if (!(await authorized(input._caller_worker_id))) return refused;\n"
    assert text.count(guard) == 3
    path.write_text(text.replace(guard, guard + "    if (!(await reached())) return unavailable;\n"))
