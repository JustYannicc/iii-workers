"""Put notes into the pool at every point where the gate can say no. For a search run only, never for main."""
import sys
from pathlib import Path
root = Path(sys.argv[1])
def edit(path, *pairs):
    f = root / path; s = f.read_text()
    for a, b in pairs:
        assert s.count(a) == 1, (path, s.count(a), a[:70])
        s = s.replace(a, b)
    f.write_text(s)
N = '(globalThis as any).__note?.'
# Where they go: a file beside the writer's own report, one line each.
edit("workers/gateway/src/team/idle-probe.ts",
 ('import type { UsageCheck }', '''import { appendFileSync } from "node:fs";
import nodePath from "node:path";
import type { UsageCheck }'''),
 ("const minute = 60_000;\n", '''const health = process.env["POOL_USAGE_HEALTH"];
const noteFile = health === undefined ? undefined : nodePath.join(nodePath.dirname(health), "notes.log");
const say = (...parts: readonly unknown[]) => {
  if (noteFile === undefined) return;
  try {
    appendFileSync(noteFile, `${new Date().toISOString().slice(11, 23)} ${parts.map(String).join(" ")}\\n`);
  } catch {}
};
(globalThis as any).__note = say;
(globalThis as any).__why = (cause: any): string => {
  try {
    const reasons = cause?.reasons ?? [cause];
    return reasons.map((r: any) => {
      const e = r?.error ?? r?.defect ?? r;
      const inner = e?.cause?.reason ?? e?.reason ?? e?.cause;
      return [r?._tag, e?._tag ?? e?.name ?? String(e), e?.code, inner?._tag ?? inner?.code ?? inner?.name, String(e?.message ?? "").slice(0, 90)].filter(Boolean).join("/");
    }).join("; ").slice(0, 300);
  } catch (error) { return "unreadable " + String(error); }
};
let beat = performance.now();
if (noteFile !== undefined) {
  setInterval(() => {
    const now = performance.now();
    if (now - beat > 300) say("STALL event loop", Math.round(now - beat - 100), "ms");
    beat = now;
  }, 100).unref();
}
const minute = 60_000;
'''),
 ("      const pauses = inventory.pauses?.();\n      const result = yield* runtime\n",
  '      const pauses = inventory.pauses?.();\n      const began = performance.now();\n      let inside = false;\n      const result = yield* runtime\n'),
 ("          Effect.suspend(() =>\n            current()\n", "          Effect.suspend(() =>\n            ((inside = true), current())\n"),
 ("                    onFailure: (error) =>\n                      error === inventorySkipped", "                    onFailure: (error) =>\n                      (say(\"INVENTORY READ FAILED\", error === inventorySkipped ? \"before it started\" : (globalThis as any).__why(error)), error) === inventorySkipped"),
 ("        .pipe(privateSql, Effect.orElseSucceed(constUndefined));\n", '''        .pipe(
          privateSql,
          Effect.tapCause((cause) => Effect.sync(() => say("INVENTORY RUN REFUSED", inside ? "inside" : "at the gate", (globalThis as any).__why(cause)))),
          Effect.orElseSucceed(constUndefined)
        );
      say("inventory", result === undefined ? "SKIPPED" : result === false ? "FAILED" : "ok", Math.round(performance.now() - began), "ms");
'''),
 ("    let last = yield* Clock.currentTimeMillis;\n", '''    // Once a second: would a request get through the gate now?
    yield* Effect.forkChild(
      Effect.gen(function* () {
        let open = true, count = 0, refused = 0, since = 0;
        while (!stopped()) {
          const began = performance.now();
          const ok = yield* runtime.run(Effect.succeed(true)).pipe(privateSql, Effect.orElseSucceed(() => false));
          const took = Math.round(performance.now() - began);
          count += 1;
          if (!ok) refused += 1;
          if (ok !== open) {
            say(ok ? `GATE open again after ${Math.round(performance.now() - since)} ms` : "GATE CLOSED", "look took", took, "ms");
            since = began;
            open = ok;
          } else if (took > 1000) say("gate look slow", took, "ms", ok);
          if (count % 300 === 0) say("gate looks", count, "refused", refused);
          yield* Effect.sleep(1000);
        }
      })
    );
    let last = yield* Clock.currentTimeMillis;
'''),
 ("        yield* tick;\n      } else {\n        signals?.record(\"scheduled_inventory_skipped\");", "        yield* tick;\n      } else {\n        say(\"inventory SKIPPED late by\", at - due);\n        signals?.record(\"scheduled_inventory_skipped\");"),
 ("      if (now >= nextProbe(last)) {\n", "      if (now >= nextProbe(last)) {\n        say(\"inventory SKIPPED, the one before spanned it\");\n"),
)
f = root / "workers/gateway/src/team/idle-probe.ts"; s = f.read_text()
assert s.rstrip().endswith("  });\n};"); s = s.rstrip()[:-len("  });\n};")] + '''  }).pipe(Effect.onExit((exit) => Effect.sync(() => say("INVENTORY LOOP ENDED", exit._tag, exit._tag === "Failure" ? (globalThis as any).__why(exit.cause) : ""))));
};
'''; f.write_text(s)
edit("workers/gateway/src/team/managed-recovery.ts",
 ("    Effect.matchCause({ onSuccess: () => true, onFailure: () => false }),\n",
  f'    Effect.tapCause((cause) => Effect.sync(() => {N}("LEDGER PASS FAILED", (globalThis as any).__why(cause)))),\n    Effect.matchCause({{ onSuccess: () => true, onFailure: () => false }}),\n'),
 ("      ledger.healthy ? egress.ready : Effect.succeed(false)\n",
  f'      ledger.healthy ? egress.ready.pipe(Effect.tap((ok) => Effect.sync(() => ok || {N}("no: route")))) : Effect.sync(() => ({N}("no: ledger"), false))\n'),
 ("            const routes = await proxy.inventory(signal);\n",
  f'            const routes = await proxy.inventory(signal).catch((error: unknown) => {{ {N}("PROXY INVENTORY FAILED", Math.round(performance.now() - start), "ms", (globalThis as any).__why(error)); throw error; }});\n            {N}("  proxy answered", Math.round(performance.now() - start), "ms", routes.map((r: any) => `${{r.account}}:${{r.connected ? "c" : "-"}}${{r.healthy ? "h" : "-"}}${{r.windows.length}}@${{r.observedAt % 60_000}}`).join(" "));\n'),
)
edit("packages/iii-effect-adapters/src/pool-runtime.ts",
 ("      if (blocked()) {\n        return false;\n      }\n      const healthy = yield* options.probe(token).pipe(\n        Effect.timeout(renewMs),\n",
  f'      if (blocked()) {{\n        {N}("no: gate", gate.isClosed() ? "closed" : "not fresh");\n        return false;\n      }}\n      const healthy = yield* options.probe(token).pipe(\n        Effect.timeout(renewMs),\n        Effect.tapCause((cause) => Effect.sync(() => {N}("no: probe", (globalThis as any).__why(cause)))),\n'),
 ("      if (!healthy || blocked()) {\n        return false;\n", f'      if (!healthy || blocked()) {{\n        if (healthy) {N}("no: gate after the probe");\n        return false;\n'),
 ("      return (yield* proof.ready) && !blocked();\n", f'      const held = yield* proof.ready;\n      if (!held || blocked()) {N}("no: lease", held);\n      return held && !blocked();\n'),
)
edit("packages/iii-effect-adapters/src/pool-confirmation.ts",
 ("      const failed = (cause: LeaseLost | SqlError.SqlError) => {\n", f'      const failed = (cause: LeaseLost | SqlError.SqlError) => {{\n        {N}("LEASE CHECK FAILED", (globalThis as any).__why(cause));\n'),
 ("    if (!suspended) {\n      suspended = true;\n", f'    if (!suspended) {{\n      {N}("PAUSE begins");\n      suspended = true;\n'),
)
edit("packages/iii-effect-adapters/src/pool-egress.ts",
 ("        Effect.tapError((failure) =>\n          Effect.sync(() => {\n            settle(isAway(failure) ? failure : undefined);\n",
  f'        Effect.tapError((failure) =>\n          Effect.sync(() => {{\n            {N}("no: route check", (globalThis as any).__why(failure));\n            settle(isAway(failure) ? failure : undefined);\n'),
)
p = root / "packages/iii-effect-adapters/src/pool-route.ts"; s = p.read_text()
a = "    const look = status(o).pipe(\n      Effect.tapError((failure) =>\n        Effect.sync(() => {\n"
assert s.count(a) == 1, "route"
s = s.replace(a, a + f'          {N}("ROUTE STATUS FAILED", (globalThis as any).__why(failure));\n')
a = "      if (Exit.isFailure(end)) {\n"; assert s.count(a) == 1
s = s.replace(a, a + f'        {N}("ROUTE FETCH FAILED", (globalThis as any).__why(end.cause));\n'); p.write_text(s)

f = root / "workers/gateway/src/team/idle-probe.ts"; s = f.read_text()
a = "    let last = yield* Clock.currentTimeMillis;\n"
assert s.count(a) == 1
s = s.replace(a, '''    // From minute 17 on: the inventory's own read every 3 seconds too, for more tries at the same path.
    yield* Effect.forkChild(
      Effect.gen(function* () {
        yield* Effect.sleep(17 * 60_000);
        say("extra reads begin");
        let count = 0, failed = 0;
        while (!stopped()) {
          const began = performance.now();
          const ok = yield* runtime.run(
            Effect.suspend(() => inventory.read.pipe(Effect.provideService(ScheduledProbe, current)))
          ).pipe(
            privateSql,
            Effect.tapCause((cause) => Effect.sync(() => say("EXTRA READ FAILED", Math.round(performance.now() - began), "ms", (globalThis as any).__why(cause)))),
            Effect.as(true),
            Effect.orElseSucceed(() => false)
          );
          count += 1;
          if (!ok) failed += 1;
          const took = Math.round(performance.now() - began);
          if (took > 1000) say("extra read slow", took, "ms", ok);
          if (count % 100 === 0) say("extra reads", count, "failed", failed);
          yield* Effect.sleep(3000);
        }
      })
    );
''' + a); f.write_text(s)
