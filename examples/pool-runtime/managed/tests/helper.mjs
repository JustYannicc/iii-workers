#!/proof/node
// Mounted at the fixed interpreter path only inside the isolated fault fixture.
const { appendFileSync, readFileSync } = process.getBuiltinModule("node:fs");
const mode = readFileSync("/proof/fault", "utf8");
const input = readFileSync(0, "utf8");
const role = input ? (JSON.parse(input)[0] ? "client" : "server") : "startup";
appendFileSync("/tmp/calls", role + "\n");
if (mode === "timeout") {
  setInterval(() => {}, 1000);
} else {
  process.stdout.write(mode === "malformed" ? "ok\nextra" : "ok\n");
  if (mode === "nonzero") process.exitCode = 1;
}
