"""Assemble only the disposable test driver. The two releases come from git archive and are never changed."""
import re
import runpy
import shutil
import sys
from pathlib import Path

fixtures = Path(__file__).resolve().parent
tests = Path("examples/pool-runtime/managed/tests")
target = tests / "build"
MINE = ("cases.py", "guide.json", "restore_steps.py", "restore_people.py", "restore_pool.py", "restore_refused.py", "copy_back.py",
        "pools-cli.mjs", "seal_gap.mjs")


def edit(name, anchor, replacement):
    path = target / name
    text = path.read_text()
    assert text.count(anchor) == 1, (name, "unexpected fixture version", anchor[:60])
    path.write_text(text.replace(anchor, replacement))


def downloads_twice():
    """What comes from outside is asked for once more before the job gives up. A build or a judgement never is."""
    edit("build.py", "def download(url, target, digest):\n", '''def fetched(*args, **kwargs):
    try:
        return run(*args, **kwargs)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        print("A download failed. Once more:", *args[:3], flush=True)
        time.sleep(10)
        return run(*args, **kwargs)


def download(url, target, digest):
''')
    edit("build.py", '    run("curl", "--fail", "--show-error"', '    fetched("curl", "--fail", "--show-error"')
    edit("build.py", '    run("pnpm", "install", "--frozen-lockfile"', '    fetched("pnpm", "install", "--frozen-lockfile"')
    edit("build.py", '    run(work / "iii", "--no-update-check", "compose", "build"',
         '    fetched(work / "iii", "--no-update-check", "compose", "build"')
    edit("build.py", 'ident = run("docker", "run", "--rm", "-d"', 'ident = fetched("docker", "run", "--rm", "-d"')
    edit("build.py", 'run("docker", "buildx", "inspect", "--bootstrap")', 'fetched("docker", "buildx", "inspect", "--bootstrap")')
    edit("build.py", '''    run("docker", "buildx", "build", "--progress=plain", "--platform", "linux/arm64", "--metadata-file", metadata,
''', '''    fetched("docker", "buildx", "build", "--progress=plain", "--platform", "linux/arm64", "--metadata-file", metadata,
''')


mode, = sys.argv[1:]
if mode == "item-gone":
    # Another pool: fourteen accounts and the packaged 1Password worker, assembled by that driver's own script.
    runpy.run_path(str(fixtures / "store/prepare14.py"))
    for name in ("item_gone.py", "restore_steps.py", "guide.json"):
        shutil.copyfile(fixtures / name, target / name)
    downloads_twice()
    edit("check.py", "HOST_MODES = {", 'HOST_MODES = {\n    "--build-item-gone": "--host-item-gone",')
    edit("check.py", '    if mode.startswith("--host-store-"):', '''    if mode == "--host-item-gone":
        import item_gone
        item_gone.exercise(work, host, tasks, install, node_trust)
    elif mode.startswith("--host-store-"):''')
    sys.exit()
module = {"restore": "restore_pool", "restore-small": "restore_pool", "restore-refused": "restore_refused", "copy-back": "copy_back"}[mode]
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
for name in MINE:
    shutil.copyfile(fixtures / name, target / name)
downloads_twice()

# The administrator of a cluster is its superuser, or a login of its own with only CREATEROLE and CREATEDB. Then the cluster's
# first login only makes that one, and reads the test's own statistics.
edit("database.py", 'POOL = "proof"\n', f'POOL = "proof"\nADMINISTRATOR = "{"dba" if mode == "restore-small" else "postgres"}"\n')
edit("database.py", "import pwd\n", "import pwd\nimport re\n")
edit("database.py", """    def __init__(self, directory, address, port):
""", """    def __init__(self, directory, address, port, administrator=None):
        self.administrator = administrator or ADMINISTRATOR
""")
edit("database.py", '                "local all postgres peer\\n"\n', """                "local all postgres peer\\n"
                "local all dba peer map=dba\\n"
""")
edit("database.py", '        log = self.directory / "postgres.log"\n', """        with (self.data / "pg_ident.conf").open("w", encoding="ascii") as ident:
            ident.write("dba postgres dba\\n")
        log = self.directory / "postgres.log"
""")
edit("database.py", '        self.started = True\n', """        self.started = True
        if self.administrator != "postgres":
            self.admin(f"CREATE ROLE {self.administrator} LOGIN CREATEROLE CREATEDB;", user="postgres")
        print("The administrator is a superuser:", self.admin("SHOW is_superuser;").decode().strip())
""")
edit("database.py", 'def admin(self, sql, db="postgres"):', 'def admin(self, sql, db="postgres", user=None):')
edit("database.py", '"-p", str(self.port), "-d", db],', '"-p", str(self.port), "-d", db, "-U", user or self.administrator],')
edit("database.py", 'cluster.admin("CREATE EXTENSION pg_stat_statements;")', 'cluster.admin("CREATE EXTENSION pg_stat_statements;", user="postgres")')
edit("database.py", '        statements.append("CREATE DATABASE managed', """        cluster.passwords = passwords
        if cluster.administrator != "postgres":
            statements.append(administrator_grant(release))
        statements.append("CREATE DATABASE managed""")
edit("database.py", "def docker_ip():", """def administrator_grant(release):
    grants = re.findall(r"^GRANT pool_owner, .+?;$", (release / "managed/database.md").read_text(), re.M | re.S)
    assert len(grants) == 1 and "pool_restore" not in grants[0]
    return grants[0]


def docker_ip():""")
edit("inside_panels.py", '"-h", cluster.sockets, "-p", str(cluster.port), "-d", "managed"]',
     '"-h", cluster.sockets, "-p", str(cluster.port), "-d", "managed", "-U", cluster.administrator]')
# Owners and rights of everything in the pool's database, down to single columns: the question the repository's own test asks.
rights = re.search(r"const rights = `(.+?)`;", Path("workers/pools/tests/setup-administrator.ts").read_text(), re.S)[1]
(target / "rights.sql").write_text(rights + ";\n")

edit("check.py", "HOST_MODES = {", f'HOST_MODES = {{\n    "--build-{mode}": "--host-{mode}",')
edit("check.py", '    if mode == "--grace":', f'''    if mode == "--host-{mode}":
        import {module}
        {module}.exercise(work, host, tasks, install, node_trust, supervise)
    elif mode == "--grace":''')
# A second pool with its own name, and a second engine directory on a used host.
edit("check.py", '"--pool", "proof", "--origin"', '"--pool", database.POOL, "--origin"')
edit("check.py", "stop_phase=None, slack=False):", "stop_phase=None, slack=False, new_engine=False):")
edit("check.py", '''    if provisioning:
        command.append("--provisioning")
''', '''    if provisioning:
        command.append("--provisioning")
    if new_engine:
        command.append("--new-engine")
''')

# 1Password is another company's service: it outlives the pool's machine and is no part of its backup.
# So the made-up store gets a directory of its own, which the test carries over as it was at the end.
edit("vault_worker.ts", '"/run/pool/state/proof-vault.json"', '"/run/pool/state/store/proof-vault.json"')
edit("fixtures.py", '    vault_file = state / "proof-vault.json"\n', '''    store = state / "store"
    store.mkdir(mode=0o700)
    os.chown(store, 10001, 10001)
    vault_file = store / "proof-vault.json"
''')
# The real worker names each item after its record. Keep the names beside the values, one item for each write.
edit("vault_worker.ts", """const persist = () => {""", """const names = "/run/pool/state/store/titles";
const persist = () => {""")
edit("vault_worker.ts", "    values.set(reference, input.value);\n", """    values.set(reference, input.value);
    appendFileSync(names, `${reference} ${input.name}\\n`, { mode: 0o600 });
""")
edit("vault_worker.ts", 'import { readFileSync, writeFileSync, renameSync } from "node:fs";',
     'import { appendFileSync, readFileSync, writeFileSync, renameSync } from "node:fs";')

# Who signs in is written into a file beside the made-up sign-in service.
edit("issuer.mjs", '    sub: "proof-member",', "    sub: subject(),")
edit("issuer.mjs", "const jwt = (nonce) => {", """const subject = () => {
  try {
    return readFileSync(`${process.argv[2]}.subject`, "utf8").trim();
  } catch {
    return "proof-member";
  }
};
const jwt = (nonce) => {""")

# The made-up provider also signs accounts in, and notes which credential each account used.
edit("fixtures.py", "subjectAltName=DNS:chatgpt.com", "subjectAltName=DNS:chatgpt.com,DNS:auth.openai.com")
edit("usage.mjs", '''} from "node:fs";
''', '''} from "node:fs";
import { randomUUID } from "node:crypto";
''')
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
const seen = new Set();
const note = (slot, bearer) => {
  const line = `${slot} ${bearer}`;
  if (!seen.has(line)) {
    seen.add(line);
    appendFileSync(`${state}/credentials-used`, `${line}\\n`);
  }
};
const exchange = (request, response) => {
  let form = "";
  request.on("data", (chunk) => {
    form += chunk;
  });
  request.on("end", () => {
    const asked = new URLSearchParams(form);
    const slot = /^made-up-code-(a[12])$/u.exec(asked.get("code") ?? "")?.[1];
    if (
      request.method !== "POST" ||
      request.url !== "/oauth/token" ||
      asked.get("grant_type") !== "authorization_code" ||
      slot === undefined ||
      !asked.get("code_verifier")
    ) {
      response.writeHead(400).end();
      return;
    }
    appendFileSync(`${state}/sign-ins`, "1");
    const claims = Buffer.from(
      JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: slot } })
    ).toString("base64url");
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        access_token: `new-${randomUUID()}`,
        refresh_token: `new-${randomUUID()}`,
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
      note(slot, request.headers.authorization);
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
edit("usage.mjs", "    let expected = Buffer.from([5, 1, 0]);",
     "    const expected = Buffer.from([5, 1, 0]);\n    let greeted = false;")
edit("usage.mjs", "      const bytes = socket.read(expected.length);",
     "      const bytes = greeted ? socket.read() : socket.read(expected.length);")
