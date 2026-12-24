// Which worker connect takes a call to come from (calling-worker.ts): the connection the engine
// stamped on it, by the name and namespace engine::workers::list gives that connection.
import assert from "node:assert/strict";

import { ConfigProvider, Effect, Layer } from "effect";
import { CurrentInvocation, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { workersList } from "../src/callees.ts";
import { CallingWorker, callingWorkerLayer } from "../src/calling-worker.ts";
import { operatorFromEnv, sendersProblem } from "../src/operator.ts";

type Row = (typeof workersList.output.Type)["workers"][number];

const row = (id: string, name: string | null, namespace?: string): Row => {
  const connected = { id, name, status: "connected" };
  return namespace === undefined ? connected : { ...connected, namespace };
};

/** One call as the engine delivers it: the stamped connection, and the name it gives the caller. */
const from = (
  payload: { readonly _caller_worker_id?: string } | null,
  worker?: string
) => ({
  caller: { function: undefined, invocation: undefined, worker },
  functionId: "connect::request",
  invocationId: "call",
  payload,
  within: undefined,
});
const stamped = (id: string) => ({ _caller_worker_id: id });

/** Who each call comes from, and how often the engine was asked who is connected. */
const asked = async (
  rows: () => readonly Row[],
  calls: readonly ReturnType<typeof from>[],
  env: Record<string, string> = {},
  together = false
) => {
  let lists = 0;
  const engine = serve(
    implement(workersList, () =>
      Effect.sync(() => {
        lists += 1;
        return { workers: [...rows()] };
      })
    )
  );
  const seen = await Effect.runPromise(
    Effect.all(
      calls.map((call) =>
        CallingWorker.use((calling) => calling.now).pipe(
          Effect.provideService(CurrentInvocation, call)
        )
      ),
      { concurrency: together ? "unbounded" : 1 }
    ).pipe(
      Effect.provide(
        Layer.mergeAll(callingWorkerLayer, engine).pipe(
          Layer.provideMerge(testLayer()),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env)))
        )
      )
    )
  );
  return { lists, seen };
};

const NOBODY = { _tag: "nobody" };
const UNKNOWN = { _tag: "unknown" };
const worker = (name: string) => ({ _tag: "worker", name });

test("a call comes from the worker its connection is, asked once per connection", async () => {
  const { lists, seen } = await asked(
    () => [row("c1", "gmail", "default"), row("c2", "todoist", "default")],
    [
      from(stamped("c1"), "gmail"),
      from(stamped("c2"), "todoist"),
      from(stamped("c1"), "gmail"),
    ]
  );
  assert.deepEqual(seen, [worker("gmail"), worker("todoist"), worker("gmail")]);
  assert.equal(lists, 1);
});

/** Two workers of one name, each in a namespace of its own. */
const twins = () => [
  row("c1", "gmail", "default"),
  row("c2", "gmail", "elsewhere"),
];

test("a worker of another namespace is nobody, whatever it is called", async () => {
  const calls = [from(stamped("c1"), "gmail"), from(stamped("c2"), "gmail")];
  const { seen } = await asked(twins, calls);
  assert.deepEqual(seen, [worker("gmail"), NOBODY]);
  // Connect placed in that namespace knows the other one.
  const there = await asked(twins, calls, { III_NAMESPACE: "elsewhere" });
  assert.deepEqual(there.seen, [NOBODY, worker("gmail")]);
});

test("a call right after connecting, which the engine names nobody for, is known by its connection", async () => {
  const { seen } = await asked(
    () => [row("c1", "gmail")],
    [from(stamped("c1"))]
  );
  assert.deepEqual(seen, [worker("gmail")]);
});

test("a call from no connection is nobody's", async () => {
  const { lists, seen } = await asked(
    () => [],
    [from({}, "gmail"), from(null)]
  );
  assert.deepEqual(seen, [NOBODY, NOBODY]);
  assert.equal(lists, 0);
});

test("a connection the engine does not list under a name yet is unknown, and known once it does", async () => {
  const names = [null, "gmail"];
  const { seen } = await asked(
    () => [row("c3", names.shift() ?? null)],
    [from(stamped("c3")), from(stamped("c3")), from(stamped("c9"))]
  );
  assert.deepEqual(seen, [UNKNOWN, worker("gmail"), UNKNOWN]);
});

test("a connection the engine names and leaves out of its list, as a tab of the console, is nobody", async () => {
  const { seen } = await asked(
    () => [row("c1", "gmail")],
    [from(stamped("c9"), "browser:tab"), from(stamped("c9"), "gmail")]
  );
  assert.deepEqual(seen, [NOBODY, NOBODY]);
});

test("many calls at once from new connections share the engine's answer", async () => {
  const calls = Array.from({ length: 50 }, () => from(stamped("c1"), "gmail"));
  const known = await asked(() => [row("c1", "gmail")], calls, {}, true);
  assert.equal(known.lists, 1);
  assert.ok(known.seen.every(({ _tag }) => _tag === "worker"));
  const unlisted = await asked(() => [], calls, {}, true);
  // The first asked before the others came, so they ask once more, together.
  assert.equal(unlisted.lists, 2);
  assert.ok(unlisted.seen.every(({ _tag }) => _tag === "nobody"));
});

test("a connection that took another name counts by the one it has now", async () => {
  const names = ["gmail", "other"];
  const { seen } = await asked(
    () => [row("c1", names.shift() ?? "other")],
    [from(stamped("c1"), "gmail"), from(stamped("c1"), "other")]
  );
  assert.deepEqual(seen, [worker("gmail"), worker("other")]);
});

test("when the engine does not say who is connected, who calls is unknown", async () => {
  const seen = await Effect.runPromise(
    CallingWorker.use((calling) => calling.now).pipe(
      Effect.provideService(CurrentInvocation, from(stamped("c1"), "gmail")),
      Effect.provide(callingWorkerLayer.pipe(Layer.provideMerge(testLayer())))
    )
  );
  assert.deepEqual(seen, { _tag: "unknown" });
});

/** The list of senders as connect reads it from its environment. */
const sendersFrom = (given: string) =>
  operatorFromEnv({ CONNECT_SENDERS: given }).senders;

test("CONNECT_SENDERS lists workers by service id, and opens nothing when it cannot be read", () => {
  assert.deepEqual(sendersFrom('{"gmail": ["newsletter"]}'), {
    gmail: ["newsletter"],
  });
  assert.equal(sendersProblem('{"gmail": ["newsletter"]}'), undefined);
  assert.equal(sendersProblem(undefined), undefined);
  for (const wrong of ["gmail", '{"gmail": "newsletter"}', "[]"]) {
    assert.deepEqual(sendersFrom(wrong), {});
    assert.match(sendersProblem(wrong) ?? "", /CONNECT_SENDERS is not JSON/u);
  }
});
