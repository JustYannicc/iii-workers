"""Instrument only a disposable copy of the Linux test harness."""
import shutil
import sys
from pathlib import Path

source = Path("examples/pool-runtime/managed/tests/release_linux")
target = source.with_name("build")
shutil.copytree(source, target)
shutil.copyfile(Path(__file__).with_name("measure.py"), target / "measure.py")
assert sys.argv[1] in {"stock", "off", "bounded"}
(target / "profile").write_text(sys.argv[1])


def change(file, old, new, count=1):
    path = target / file
    data = path.read_text()
    assert data.count(old) == count, (file, old)
    path.write_text(data.replace(old, new))


for file in ("usage.mjs", "records.mjs", "reading.mjs", "snapshot.py", "fixtures.py", "sampling.py"):
    path = target / file
    path.write_text(path.read_text().replace('"a1"', '"slotprobeone"').replace('"a2"', '"slotprobetwo"'))
change("renewals.py", "'a2'", "'slotprobetwo'", 1)
change("renewals.py", 'b"a2|claimed"', 'b"slotprobetwo|claimed"')
change("replacements.py", "'a2'", "'slotprobetwo'")
change("usage.mjs", '      const slot = request.headers["chatgpt-account-id"];', '''
      const slot = request.headers["chatgpt-account-id"];
      if (request.method === "POST" && request.url === "/backend-api/codex/responses" &&
          request.headers.host === host && ["slotprobeone", "slotprobetwo"].includes(slot)) {
        let body = "";
        request.on("data", (part) => {body += part;});
        request.on("end", () => {
          if (body.includes("providerprobeone")) {
            writeFileSync(state + "/observed-refusal", "ok");
            response.writeHead(429, {"Retry-After": "1", "Content-Type": "application/json"});
            response.end(JSON.stringify({error: {message: "refusalprobeone"}}));
            return;
          }
          if (!body.includes("promptprobeone")) return response.writeHead(400).end();
          const done = {type: "response.completed", response: {
            id: "resp_outputprobeone", object: "response", model: "gpt-5", status: "completed",
            output: [], usage: {input_tokens: 3, output_tokens: 2, total_tokens: 5}
          }};
          response.writeHead(200, {"content-type": "text/event-stream"});
          response.end("data: " + JSON.stringify(done) + "\\n\\n");
          writeFileSync(state + "/observed-turn", "ok");
        });
        return;
      }''')
change("client.mjs", "const policy = await post", "const adminAt = Date.now();\nconst policy = await post")
change("client.mjs", 'process.stdout.write(\n  "MANAGED_ROUTE_PROOF_PASS identity administrator socket\\n"\n);', '''
const modelAt = Date.now();
const turn = await post("/v1/responses", {
  model: "gpt-5", input: "promptprobeone", stream: false
}, issued.body.key).catch(() => ({status: 0}));
const finishedAt = Date.now();
const refusal = await post("/v1/responses", {
  model: "gpt-5", input: "providerprobeone", stream: false
}, issued.body.key).catch(() => ({status: 0}));
const refusedAt = Date.now();
const rejected = await post("/v1/responses", {
  model: "gpt-5", input: "promptprobetwo", stream: false
}, "sk-memberkeyprobeone").catch(() => ({status: 0}));
process.stdout.write(JSON.stringify({
  ok: true, adminAt, modelAt, finishedAt, deniedAt: Date.now(),
  modelStatus: turn.status, completed: turn.body?.status === "completed",
  refusedAt, provider: refusal.status, rejected: rejected.status, length: issued.body.key.length,
  digest: createHash("sha256").update(issued.body.key).digest("hex")
}));''')
change("routes.py", '    if result != "MANAGED_ROUTE_PROOF_PASS identity administrator socket":',
       '    report = json.loads(result)\n    if report.get("ok") is not True:')
with (target / "routes.py").open("a") as file:
    file.write("\n    return report\n")
change("check.py", "import observe\n", "import observe\nimport measure\n")
change("check.py", "        fixtures.prepare(host, ca)", "        fixtures.prepare(host, ca)\n        measure.seed(host)", 2)
change("check.py", "        replacement, second, _ = install", "        measure.transition(host)\n        replacement, second, _ = install")
change("check.py", "            check(project, images)\n            print(\"Identity", """            measure.exercise(project, phase, cluster, lambda: check(project, images))
            print("Identity""")
change("check.py", "                check(project, images)\n", "                measure.exercise(project, 'grace', cluster, lambda: check(project, images))\n")
change("replacements.py", "        assert held(cluster) == before_hold", """        assert held(cluster) == before_hold
        import measure
        measure.exercise(project, "replaced" + str(code), cluster, None)""")
change("fixtures.py", '"ref-a1"', '"ref-slotprobeone"')
change("fixtures.py", '"ref-a2"', '"ref-slotprobetwo"')
change("standins.ts", 'if (process.argv.includes("--egress")) {', '''
if (process.argv.includes("--probe-call")) {
  const { registerWorker } = await import("iii-sdk");
  const caller = registerWorker("ws://127.0.0.1:39869", {
    enableMetricsReporting: false, otel: { serviceName: "callerprobeone" }, workerName: "callerprobeone",
  });
  const call = (function_id, payload) => caller.call({function_id, payload, timeoutMs: 4000});
  const ok = await call("pools::status", {});
  if (!ok.ready) throw new Error("status failed");
  for (const [id, payload] of [
    ["events::settings-content", {path: "errorprobeone"}],
    ["access::enrollment::daily", {windows: [{from: 0, to: 1}]}],
  ]) {
    const result = await call(id, payload).then(() => false, () => true);
    if (!result) throw new Error("expected a refusal");
  }
  await caller.shutdown?.();
  process.exit(0);
} else if (process.argv.includes("--egress")) {''')
