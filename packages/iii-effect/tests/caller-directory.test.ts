// Which worker a connection is: what the directory asks the engine, what it remembers, and what it
// answers when the engine does not.
import assert from "node:assert/strict";

import { Deferred, Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import {
  ANSWERED_WITHIN,
  callerDirectory,
  NOT_AGAIN_WITHIN,
  REMEMBERED,
} from "../src/caller-directory.ts";
import type { AskEngine } from "../src/caller-directory.ts";
import { CallFailed } from "../src/failures.ts";

interface Connection {
  readonly id: string;
  readonly name: string;
  readonly namespace: string;
  /** The engine's list leaves out a connection that gave no process id, as a console page. */
  readonly unlisted?: boolean;
}

/** An engine with these connections, which the test may change, and what it was asked. */
const engine = (connections: Connection[]) => {
  const asked: string[] = [];
  const ask: AskEngine = (functionId, payload) => {
    asked.push(functionId.replace("engine::workers::", ""));
    if (functionId === "engine::workers::list") {
      return Effect.succeed({
        workers: [
          // Rows the engine may hold beside named workers: neither stands in the way.
          { id: "unnamed", name: null, namespace: "default" },
          "not a row",
          ...connections.filter(({ unlisted }) => unlisted !== true),
        ],
      });
    }
    const found = connections.find(
      ({ name, namespace }) =>
        name === payload.name && namespace === payload.namespace
    );
    return found === undefined
      ? Effect.fail(
          new CallFailed({ code: "NOT_FOUND", functionId, message: "none" })
        )
      : Effect.succeed({ functions: [], observers: [], worker: found });
  };
  return { ask, asked };
};

const billing = { id: "c-1", name: "billing", namespace: "default" };
const page = {
  id: "c-2",
  name: "browser:4d58c11a",
  namespace: "default",
  unlisted: true,
};

test("a worker of this namespace is recognised, and asked about once", () => {
  const { ask, asked } = engine([billing]);
  const { recognise } = callerDirectory(ask, "default");
  assert.equal(Effect.runSync(recognise("c-1", "billing")), "recognised");
  assert.equal(Effect.runSync(recognise("c-1", "billing")), "recognised");
  assert.deepEqual(asked, ["list"]);
});

test("one list answers for every worker on it", () => {
  const { ask, asked } = engine([
    billing,
    { id: "c-3", name: "orders", namespace: "default" },
  ]);
  const { recognise } = callerDirectory(ask, "default");
  assert.equal(Effect.runSync(recognise("c-1", "billing")), "recognised");
  assert.equal(Effect.runSync(recognise("c-3", "orders")), "recognised");
  assert.deepEqual(asked, ["list"]);
});

test("a console page, which the list leaves out, is found by name and namespace", () => {
  const { ask, asked } = engine([billing, page]);
  const { recognise } = callerDirectory(ask, "default");
  assert.equal(Effect.runSync(recognise(page.id, page.name)), "recognised");
  assert.equal(Effect.runSync(recognise(page.id, page.name)), "recognised");
  assert.deepEqual(asked, ["list", "info"]);
});

test("a worker of another namespace is not this namespace's worker of that name", () => {
  const { ask, asked } = engine([
    billing,
    { ...billing, id: "c-9", namespace: "team-b" },
  ]);
  const { recognise } = callerDirectory(ask, "default");
  assert.equal(Effect.runSync(recognise("c-9", "billing")), "elsewhere");
  assert.equal(Effect.runSync(recognise("c-9", "billing")), "elsewhere");
  assert.equal(Effect.runSync(recognise("c-1", "billing")), "recognised");
  assert.deepEqual(asked, ["list"]);
  const there = callerDirectory(ask, "team-b");
  assert.equal(Effect.runSync(there.recognise("c-9", "billing")), "recognised");
  assert.equal(Effect.runSync(there.recognise("c-1", "billing")), "elsewhere");
});

const tab = { ...page, id: "c-20", namespace: "console" };

/** What a worker in `default` that takes pages from `console` makes of these connections. */
const withConsole = (...connections: Connection[]) => {
  const { ask, asked } = engine([billing, page, ...connections]);
  const { recognise } = callerDirectory(ask, "default", "console");
  return {
    asked,
    found: (id: string, name: string) => Effect.runSync(recognise(id, name)),
  };
};

test("a page of the namespace pages may come from is the console's, at every call", () => {
  const { asked, found } = withConsole(tab);
  for (let call = 0; call < 3; call += 1) {
    assert.equal(found(tab.id, tab.name), "console");
  }
  assert.deepEqual(asked, ["list", "info", "info"]);
  assert.equal(found(page.id, page.name), "recognised");
});

test("a page the list has is the console's too, at every call", () => {
  // Not every client that calls itself a page leaves its process id out.
  const { asked, found } = withConsole({ ...tab, unlisted: false });
  assert.equal(found(tab.id, tab.name), "console");
  assert.equal(found(tab.id, tab.name), "console");
  assert.deepEqual(asked, ["list"]);
});

test("without the option a page of another namespace is not recognised", () => {
  const { ask } = engine([tab]);
  const { recognise } = callerDirectory(ask, "default");
  assert.equal(Effect.runSync(recognise(tab.id, tab.name)), "elsewhere");
});

test("a page of a third namespace is not recognised", () => {
  const stranger = { ...tab, id: "c-21", namespace: "team-b" };
  for (const unlisted of [true, false]) {
    const { found } = withConsole({ ...stranger, unlisted });
    assert.equal(found(stranger.id, stranger.name), "elsewhere");
  }
});

test("a worker that is no page is not recognised in the console's namespace, whatever its name", () => {
  for (const name of ["billing", "gateway", "browser", "x-browser:1"]) {
    for (const unlisted of [true, false]) {
      const { found } = withConsole({
        id: "c-22",
        name,
        namespace: "console",
        unlisted,
      });
      assert.equal(found("c-22", name), "elsewhere", name);
    }
  }
});

test("a page's name on another connection is not recognised", () => {
  const { found } = withConsole(tab);
  assert.equal(found("c-23", tab.name), "elsewhere");
  assert.equal(found(tab.id, "browser:another"), "elsewhere");
  // The page itself is, before and after.
  assert.equal(found(tab.id, tab.name), "console");
});

test("a page found nowhere is asked about once and not again for a while", () => {
  const { asked, found } = withConsole();
  assert.equal(found("c-24", "browser:gone"), "elsewhere");
  assert.equal(found("c-24", "browser:gone"), "elsewhere");
  assert.deepEqual(asked, ["list", "info", "info"]);
});

test("while the engine does not say who a page is, nobody knows, and the next call asks again", () => {
  const { ask } = engine([tab]);
  let away = true;
  const { recognise } = callerDirectory(
    (functionId, payload) =>
      away && payload.namespace === "console"
        ? Effect.fail(
            new CallFailed({ code: "TIMEOUT", functionId, message: "slow" })
          )
        : ask(functionId, payload),
    "default",
    "console"
  );
  assert.equal(Effect.runSync(recognise(tab.id, tab.name)), "unanswered");
  away = false;
  assert.equal(Effect.runSync(recognise(tab.id, tab.name)), "console");
});

test("taking pages from the worker's own namespace changes nothing", () => {
  const { ask, asked } = engine([page]);
  const { recognise } = callerDirectory(ask, "default", "default");
  assert.equal(Effect.runSync(recognise(page.id, page.name)), "recognised");
  assert.equal(Effect.runSync(recognise("c-24", "browser:gone")), "elsewhere");
  assert.deepEqual(asked, ["list", "info", "list", "info"]);
});

test("a connection the engine does not have is not recognised, whoever holds the name", () => {
  const { ask } = engine([billing]);
  const { recognise } = callerDirectory(ask, "default");
  assert.equal(Effect.runSync(recognise("c-7", "billing")), "elsewhere");
  assert.equal(Effect.runSync(recognise("c-8", "nobody")), "elsewhere");
});

test("a caller that was not found is not asked about again for a while", async () => {
  const { ask, asked } = engine([billing]);
  const { recognise } = callerDirectory(ask, "default");
  await Effect.runPromise(
    Effect.gen(function* again() {
      for (let call = 0; call < 3; call += 1) {
        assert.equal(yield* recognise("c-7", "nobody"), "elsewhere");
      }
      assert.deepEqual(asked, ["list", "info"]);
      yield* TestClock.adjust(NOT_AGAIN_WITHIN);
      assert.equal(yield* recognise("c-7", "nobody"), "elsewhere");
      assert.deepEqual(asked, ["list", "info", "list", "info"]);
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

test("a call the engine makes itself has no connection and is the engine's", () => {
  const { ask, asked } = engine([billing]);
  const { recognise } = callerDirectory(ask, "default");
  assert.equal(
    Effect.runSync(recognise(undefined, "iii-engine")),
    "recognised"
  );
  // A connection says which one it is, whatever its name.
  assert.equal(Effect.runSync(recognise("c-7", "iii-engine")), "elsewhere");
  assert.deepEqual(asked, ["list", "info"]);
});

test("a connection that registers again under another name is asked about again", () => {
  const connections = [{ ...billing }];
  const { ask, asked } = engine(connections);
  const { recognise } = callerDirectory(ask, "default");
  assert.equal(Effect.runSync(recognise("c-1", "billing")), "recognised");
  connections[0] = { ...billing, name: "orders" };
  assert.equal(Effect.runSync(recognise("c-1", "orders")), "recognised");
  assert.equal(Effect.runSync(recognise("c-1", "billing")), "elsewhere");
  assert.deepEqual(asked, ["list", "list", "list", "info"]);
});

test("a call without a connection or a name asks nothing", () => {
  const { ask, asked } = engine([billing]);
  const { recognise } = callerDirectory(ask, "default");
  for (const [id, name] of [
    [undefined, "billing"],
    ["", "billing"],
    ["c-1", undefined],
    ["c-1", ""],
  ] as const) {
    assert.equal(Effect.runSync(recognise(id, name)), "unidentified");
  }
  assert.deepEqual(asked, []);
});

test("an engine that refuses the question or answers something else is no recognition, and is asked again", () => {
  const { ask } = engine([billing]);
  let answer: Effect.Effect<unknown, CallFailed> | undefined = Effect.fail(
    new CallFailed({
      code: "FORBIDDEN",
      functionId: "engine::workers::list",
      message: "no",
    })
  );
  const { recognise } = callerDirectory(
    (functionId, payload) => answer ?? ask(functionId, payload),
    "default"
  );
  assert.equal(Effect.runSync(recognise("c-1", "billing")), "unanswered");
  // Neither a list, nor a list without the caller and then no answer about who has the name.
  for (const other of [{ nodes: [] }, { workers: [] }]) {
    answer = Effect.succeed(other);
    assert.equal(Effect.runSync(recognise("c-1", "billing")), "unanswered");
  }
  answer = undefined;
  assert.equal(Effect.runSync(recognise("c-1", "billing")), "recognised");
});

test("an engine that does not answer is given up on, and the next call asks again", async () => {
  const { ask } = engine([billing]);
  let silent = true;
  const { recognise } = callerDirectory(
    (functionId, payload) => (silent ? Effect.never : ask(functionId, payload)),
    "default"
  );
  const found = await Effect.runPromise(
    Effect.gen(function* silence() {
      const waiting = yield* Effect.forkChild(recognise("c-1", "billing"));
      yield* TestClock.adjust(ANSWERED_WITHIN);
      const first = yield* Fiber.join(waiting);
      silent = false;
      return [first, yield* recognise("c-1", "billing")];
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.deepEqual(found, ["unanswered", "recognised"]);
});

test("calls that arrive together from a new connection ask once", async () => {
  const { ask, asked } = engine([billing]);
  const found = await Effect.runPromise(
    Effect.gen(function* together() {
      const answer = yield* Deferred.make<undefined>();
      const { recognise } = callerDirectory(
        (functionId, payload) =>
          Deferred.await(answer).pipe(Effect.andThen(ask(functionId, payload))),
        "default"
      );
      const calls = yield* Effect.forkChild(
        Effect.all(
          Array.from({ length: 20 }, () => recognise("c-1", "billing")),
          { concurrency: "unbounded" }
        )
      );
      yield* Deferred.succeed(answer, undefined);
      return yield* Fiber.join(calls);
    })
  );
  assert.deepEqual(new Set(found), new Set(["recognised"]));
  assert.deepEqual(asked, ["list"]);
});

test("the connections remembered are bounded, and a forgotten one is asked about again", () => {
  const many = Array.from({ length: REMEMBERED + 1 }, (_, index) => ({
    id: `c-${index}`,
    name: `worker-${index}`,
    namespace: "default",
  }));
  const { ask, asked } = engine(many);
  const { recognise } = callerDirectory(ask, "default");
  const last = `${REMEMBERED}`;
  assert.equal(
    Effect.runSync(recognise(`c-${last}`, `worker-${last}`)),
    "recognised"
  );
  assert.deepEqual(asked, ["list"]);
  // The first one made room for the last, so it is asked about again.
  assert.equal(Effect.runSync(recognise("c-0", "worker-0")), "recognised");
  assert.deepEqual(asked, ["list", "list", "info"]);
});

test("a call without its caller's name is known by its connection, asked about once", () => {
  const { ask, asked } = engine([
    billing,
    { ...billing, id: "c-9", namespace: "team-b" },
  ]);
  const { lookUp, recognise } = callerDirectory(ask, "default");
  assert.deepEqual(Effect.runSync(lookUp("c-1")), {
    name: "billing",
    recognition: "recognised",
  });
  assert.deepEqual(Effect.runSync(lookUp("c-9")), {
    name: "billing",
    recognition: "elsewhere",
  });
  // Its later calls carry the name, and cost no question either.
  assert.equal(Effect.runSync(recognise("c-1", "billing")), "recognised");
  assert.deepEqual(asked, ["list"]);
});

test("a connection the engine's list has no name for is unanswered, never named, until it has one", () => {
  const late = { ...billing, id: "unnamed" };
  const connections: Connection[] = [];
  const { ask, asked } = engine(connections);
  const { lookUp } = callerDirectory(ask, "default");
  const nameless = { name: undefined, recognition: "unanswered" };
  // Listed without a name, and not listed at all.
  assert.deepEqual(Effect.runSync(lookUp("unnamed")), nameless);
  assert.deepEqual(Effect.runSync(lookUp("c-77")), nameless);
  connections.push(late);
  assert.deepEqual(Effect.runSync(lookUp("unnamed")), {
    name: "billing",
    recognition: "recognised",
  });
  assert.deepEqual(asked, ["list", "list", "list"]);
});

test("a call from no connection names nobody, and nothing is asked", () => {
  const { ask, asked } = engine([billing]);
  const { lookUp } = callerDirectory(ask, "default");
  for (const id of [undefined, ""]) {
    assert.deepEqual(Effect.runSync(lookUp(id)), {
      name: undefined,
      recognition: "unidentified",
    });
  }
  assert.deepEqual(asked, []);
});

test("a call without its caller's name is unanswered while the engine refuses its list", () => {
  const { lookUp } = callerDirectory(
    (functionId) =>
      Effect.fail(
        new CallFailed({ code: "FORBIDDEN", functionId, message: "no" })
      ),
    "default"
  );
  assert.deepEqual(Effect.runSync(lookUp("c-1")), {
    name: undefined,
    recognition: "unanswered",
  });
});

test("many calls without a name share the engine's answer, and a remembered one waits for nobody", async () => {
  const { ask, asked } = engine([billing]);
  let slow = false;
  const { lookUp } = callerDirectory(
    (functionId, payload) =>
      slow
        ? Effect.never
        : Effect.delay(ask(functionId, payload), Duration.millis(200)),
    "default"
  );
  const found = await Effect.runPromise(
    Effect.gen(function* burst() {
      const calls = yield* Effect.forkChild(
        Effect.all(
          Array.from({ length: 50 }, () => lookUp("unnamed")),
          { concurrency: "unbounded" }
        )
      );
      yield* TestClock.adjust(Duration.seconds(1));
      const nameless = yield* Fiber.join(calls);
      slow = true;
      const stuck = yield* Effect.forkChild(lookUp("c-77"));
      yield* TestClock.adjust(Duration.millis(1));
      const remembered = yield* lookUp("c-1");
      yield* Fiber.interrupt(stuck);
      return { nameless, remembered };
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(
    found.nameless.every(({ recognition }) => recognition === "unanswered")
  );
  assert.equal(found.remembered.recognition, "recognised");
  // The first asked before the others came, so they ask once more, together.
  assert.ok(asked.length <= 2, `${asked.length} lists`);
});

test("a list that was given up on or failed leaves the calls that waited for it to ask again", async () => {
  for (const first of ["given up on", "failed"] as const) {
    const { ask, asked } = engine([billing]);
    let lists = 0;
    const { lookUp } = callerDirectory((functionId, payload) => {
      lists += 1;
      if (lists > 1) {
        return ask(functionId, payload);
      }
      return first === "failed"
        ? Effect.delay(
            Effect.fail(
              new CallFailed({ code: "TIMEOUT", functionId, message: "late" })
            ),
            Duration.millis(200)
          )
        : Effect.never;
    }, "default");
    // oxlint-disable-next-line no-await-in-loop -- one engine after the other.
    const found = await Effect.runPromise(
      Effect.gen(function* waiting() {
        const asking = yield* Effect.forkChild(lookUp("c-1"));
        yield* TestClock.adjust(Duration.millis(1));
        const waiter = yield* Effect.forkChild(lookUp("c-1"));
        yield* TestClock.adjust(ANSWERED_WITHIN);
        yield* Fiber.join(asking);
        yield* Fiber.join(waiter);
        return yield* lookUp("c-1");
      }).pipe(Effect.provide(TestClock.layer()))
    );
    assert.equal(found.recognition, "recognised", first);
    assert.equal(asked.length, 1, first);
  }
});
