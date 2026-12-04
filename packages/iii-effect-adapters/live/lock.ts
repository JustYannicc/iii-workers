// Proof on the engine in III_URL: two processes contend for one lock for 2 seconds and never hold
// it at once. Each records when it entered and left; the script starts the second and compares.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { text } from "node:stream/consumers";

import { Clock, Effect, Exit, Schema } from "effect";
import { call, defineFunction, layer as worker } from "iii-effect";
import { stateGet, stateKeys, stateTake } from "iii-effect/state";

import { withLock } from "../src/lock.ts";

const KEY = "section";
const CONTEND_MILLIS = 2000;

const [role = "parent", scopeArgument, startArgument] = process.argv.slice(2);
const scope = scopeArgument ?? `signalbox-live-lock-${process.pid}`;
const failures: string[] = [];

// Runs this script again as another process; succeeds with what it printed after `RESULT `.
const runScript = (args: readonly string[]) =>
  Effect.tryPromise({
    catch: (error) => error,
    try: async () => {
      const child = spawn(process.execPath, [import.meta.filename, ...args], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      const [stdout] = await Promise.all([
        text(child.stdout),
        once(child, "exit"),
      ]);
      if (child.exitCode !== 0) {
        throw new Error(
          `${String(args[0])} process exited with ${String(child.exitCode)}`
        );
      }
      const line = stdout
        .split("\n")
        .find((each) => each.startsWith("RESULT "));
      return line?.slice("RESULT ".length);
    },
  });

const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
  );
  if (!ok) {
    failures.push(label);
  }
};

const listGroups = defineFunction({
  description: "List the state scopes that hold values.",
  id: "state::list_groups",
  input: Schema.Struct({}),
  output: Schema.Struct({ groups: Schema.Array(Schema.String) }),
});

const Visits = Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite]));
const readVisits = Schema.decodeUnknownSync(Schema.fromJsonString(Visits));

// From the shared start until 2 s later: take the lock, stay 30 ms, leave, pause 10 ms outside.
const contend = (startAt: number) =>
  Effect.gen(function* contendFor() {
    yield* Effect.sleep(
      Math.max(0, startAt - (yield* Clock.currentTimeMillis))
    );
    const visits: [number, number][] = [];
    const section = Effect.gen(function* section() {
      const entered = yield* Clock.currentTimeMillis;
      yield* Effect.sleep("30 millis");
      visits.push([entered, yield* Clock.currentTimeMillis]);
    }).pipe(withLock(KEY, { lease: "10 seconds", poll: "10 millis", scope }));
    while ((yield* Clock.currentTimeMillis) < startAt + CONTEND_MILLIS) {
      yield* section;
      yield* Effect.sleep("10 millis");
    }
    return visits;
  });

const runOther = (startAt: number) =>
  runScript(["other", scope, String(startAt)]).pipe(
    Effect.map((payload) => (payload === undefined ? [] : readVisits(payload)))
  );

const parent = Effect.gen(function* parent() {
  const startAt = (yield* Clock.currentTimeMillis) + 2000;
  const [mine, theirs] = yield* Effect.all(
    [contend(startAt), runOther(startAt)],
    {
      concurrency: 2,
    }
  );
  console.log(
    `entries: ${mine.length} here, ${theirs.length} in the other process`
  );
  check("both processes got the lock", mine.length > 0 && theirs.length > 0);
  const all = [...mine, ...theirs].toSorted(([a], [b]) => a - b);
  const overlaps = all.filter(([entered], index) => {
    const before = all[index - 1];
    return before !== undefined && entered < before[1];
  });
  check(
    "no two holders at once",
    overlaps.length === 0,
    `${all.length} sections over ${(all.at(-1)?.[1] ?? 0) - (all[0]?.[0] ?? 0)} ms, ${overlaps.length} overlapping`
  );
  const left = yield* call(stateGet, { key: KEY, scope });
  check(
    "released lock holds the free marker",
    JSON.stringify(left) === '{"holder":null,"until":0}',
    JSON.stringify(left)
  );
});

// The released lock leaves its key holding the free marker; delete it, then the scope should be gone.
const cleanUp = Effect.gen(function* cleanUp() {
  yield* call(stateTake, { key: KEY, scope });
  const { keys } = yield* call(stateKeys, { scope });
  check("every key deleted", keys.length === 0, JSON.stringify(keys));
  const { groups } = yield* call(listGroups, {});
  check(
    "the emptied scope is gone from state::list_groups",
    !groups.includes(scope)
  );
});

const live = worker({
  description: "Live check of iii-effect-adapters/Lock.",
  name: `signalbox-live-lock-${process.pid}`,
  version: "0.0.0-live",
});

if (role === "other") {
  const visits = await Effect.runPromise(
    contend(Number(startArgument)).pipe(Effect.provide(live))
  );
  console.log(`RESULT ${JSON.stringify(visits)}`);
  process.exit(0);
}

console.log(`scope ${scope}`);
const exit = await Effect.runPromiseExit(
  parent.pipe(Effect.ensuring(Effect.orDie(cleanUp)), Effect.provide(live))
);
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failures.push("the script failed");
}
console.log(
  failures.length === 0 ? "all checks passed" : `${failures.length} failed`
);
process.exit(failures.length === 0 ? 0 : 1);
