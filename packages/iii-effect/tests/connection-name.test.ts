// The name gate: a worker's outbound calls wait until the engine lists its connection under its
// name, at start and after every reconnect, and invocations the engine sends it never wait. The
// fake engine below withholds the name until the test tells it, and stamps each call named only
// when it arrives after that, so the race is decided by the order of events, never by time: the
// clock is a TestClock the test moves.
import assert from "node:assert/strict";

import { Duration, Effect, Fiber, Layer, Schema, Stream } from "effect";
import type { Scope } from "effect";
import { TestClock } from "effect/testing";
import { InvocationError } from "iii-sdk";
import { test } from "vitest";

import {
  GateNotices,
  NAME_GATE_ACTION,
  nameGate,
  nameGateEvents,
  reconnectsOf,
} from "../src/connection-name.ts";
import type { NameGate, NameGateCode } from "../src/connection-name.ts";
import { untracedLogging } from "../src/connection.ts";
import { fromClient } from "../src/sdk-client.ts";
import { asUnit } from "../src/wide-event.ts";
import { fakeSdk } from "./fake-sdk.ts";

const PROBE = "probe::who";
const decodeProbe = Schema.decodeUnknownSync(
  Schema.Struct({ named: Schema.Boolean })
);
const NAMED_LIST = { workers: [{ id: "w-1", name: "caller" }] };

type ListMode = "answers" | "refuses" | "hangs" | "fails-once" | "by-hand";

/** An engine whose `engine::workers::list` and stamping of callers the test drives. */
const fakeEngine = (list: ListMode = "answers") => {
  const engine = {
    lists: 0,
    /** The test's TestClock time, which the test keeps here as it moves the clock. */
    now: 0,
    probes: 0,
    released: false,
    state: "connected",
    /** How many times the connection state was read: the gate's polling, while it polls. */
    checks: 0,
  };
  /** Each probe as it reached the engine: the timeout it carried, and when. */
  const sent: {
    readonly timeoutMs: number | undefined;
    readonly at: number;
  }[] = [];
  /** List calls the test answers itself (`by-hand`), oldest first. */
  const pending: PromiseWithResolvers<typeof NAMED_LIST>[] = [];
  const sdk = fakeSdk({
    builtins: {
      "engine::workers::list": async () => {
        engine.lists += 1;
        if (engine.state !== "connected" || list === "hangs") {
          // The SDK holds a call while the connection is down; this one is never answered.
          await Promise.withResolvers<never>().promise;
        }
        if (list === "by-hand") {
          const answer = Promise.withResolvers<typeof NAMED_LIST>();
          pending.push(answer);
          return await answer.promise;
        }
        if (
          list === "refuses" ||
          (list === "fails-once" && engine.lists === 1)
        ) {
          throw new InvocationError({
            code: list === "refuses" ? "FORBIDDEN" : "TIMEOUT",
            function_id: "engine::workers::list",
            message: "no list",
          });
        }
        return {
          workers: [{ id: "w-1", name: engine.released ? "caller" : "" }],
        };
      },
      [PROBE]: () => {
        engine.probes += 1;
        return { named: engine.released };
      },
    },
    connection: () => {
      engine.checks += 1;
      return engine.state;
    },
  });
  const client = {
    ...sdk.client,
    call: async (request: Parameters<typeof sdk.client.call>[0]) => {
      if (request.function_id === PROBE) {
        sent.push({ at: engine.now, timeoutMs: request.timeoutMs });
      }
      return await sdk.client.call(request);
    },
    connectionEpoch: 1,
    workerId: "w-1",
  };
  return {
    client,
    engine,
    handlers: sdk.handlers,
    pending,
    /** The socket opens again: a new connection, whose name the engine does not know yet. */
    reopen: () => {
      engine.state = "connected";
      engine.released = false;
      client.connectionEpoch += 1;
    },
    sent,
  };
};
type FakeEngine = ReturnType<typeof fakeEngine>;

const workerOn = (fake: FakeEngine, named: NameGate | undefined) =>
  fromClient(fake.client, {
    name: "caller",
    named,
    reconnects: Stream.never,
    shutdownGrace: Duration.zero,
  });

/** Move the TestClock one poll, keeping the fake engine's idea of the time. */
const step = (fake: FakeEngine) =>
  Effect.suspend(() => {
    fake.engine.now += 5;
    return TestClock.adjust("5 millis");
  });

/** Move the TestClock one poll at a time until `done` holds. */
const until = (fake: FakeEngine, what: string, done: () => boolean) =>
  Effect.gen(function* stepping() {
    for (let count = 0; !done(); count += 1) {
      if (count > 10_000) {
        return yield* Effect.die(new Error(`never happened: ${what}`));
      }
      yield* step(fake);
    }
  });

const steps = (fake: FakeEngine, count: number) =>
  Effect.gen(function* stepping() {
    for (let done = 0; done < count; done += 1) {
      yield* step(fake);
    }
  });

/** What became of one probe: named or not, or the code it failed with. */
type Outcome = boolean | string;

/** Call the probe in the background; what becomes of it lands in `outcomes`. */
const probe = (
  worker: ReturnType<typeof workerOn>,
  outcomes: Outcome[],
  timeout?: Duration.Input
) =>
  worker
    .invoke({
      dispatch: undefined,
      functionId: PROBE,
      metadata: undefined,
      namespace: undefined,
      payload: {},
      timeout:
        timeout === undefined ? undefined : Duration.fromInputUnsafe(timeout),
    })
    .pipe(
      Effect.match({
        onFailure: ({ code }): Outcome => code,
        onSuccess: (answer): Outcome => decodeProbe(answer).named,
      }),
      Effect.tap((outcome) =>
        Effect.sync(() => {
          outcomes.push(outcome);
        })
      ),
      Effect.forkChild
    );

/** The gate's notices, as they come. */
const noticed = (gate: NameGate, codes: NameGateCode[]) =>
  Effect.forkChild(
    Stream.runForEach(gate.notices, ({ code }) =>
      Effect.sync(() => {
        codes.push(code);
      })
    )
  );

const onTestClock = async <A>(
  program: Effect.Effect<A, unknown, Scope.Scope>
) =>
  await Effect.runPromise(
    program.pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );

/** A fresh connection's first call: the engine tells the name only once the call could go. */
const firstCall = (gated: boolean) =>
  Effect.gen(function* freshConnection() {
    const fake = fakeEngine();
    const named = gated ? yield* nameGate(fake.client) : undefined;
    const outcomes: Outcome[] = [];
    yield* probe(workerOn(fake, named), outcomes);
    yield* until(
      fake,
      "the gate asks for the name, or the call arrives",
      () => fake.engine.lists > 0 || fake.engine.probes > 0
    );
    fake.engine.released = true;
    yield* until(fake, "the answer", () => outcomes.length > 0);
    return outcomes[0];
  }).pipe(Effect.scoped);

const CONNECTIONS = 50;

const unnamedOf = (gated: boolean) =>
  Effect.gen(function* manyConnections() {
    let unnamed = 0;
    for (let i = 0; i < CONNECTIONS; i += 1) {
      if ((yield* firstCall(gated)) !== true) {
        unnamed += 1;
      }
    }
    return unnamed;
  });

test("without the gate, every fresh connection's first call reaches the fake engine unnamed", async () => {
  assert.equal(await onTestClock(unnamedOf(false)), CONNECTIONS);
});

test("with the gate, no fresh connection's first call arrives unnamed", async () => {
  assert.equal(await onTestClock(unnamedOf(true)), 0);
});

test("after a reconnect, calls wait for the name again: those made during the outage and right after", async () => {
  const outcomes: Outcome[] = [];
  const fake = fakeEngine();
  await onTestClock(
    Effect.gen(function* reconnecting() {
      const worker = workerOn(fake, yield* nameGate(fake.client));
      fake.engine.released = true;
      yield* probe(worker, outcomes);
      yield* until(fake, "the first answer", () => outcomes.length === 1);

      fake.engine.state = "reconnecting";
      yield* probe(worker, outcomes);
      yield* probe(worker, outcomes);
      yield* steps(fake, 20);
      assert.equal(fake.engine.probes, 1, "no call goes while disconnected");

      const listsBefore = fake.engine.lists;
      fake.reopen();
      yield* probe(worker, outcomes);
      yield* until(
        fake,
        "the gate asks for the new connection's name",
        () => fake.engine.lists > listsBefore
      );
      assert.equal(fake.engine.probes, 1, "no call goes before the name");

      fake.engine.released = true;
      yield* until(fake, "every answer", () => outcomes.length === 4);
    })
  );
  assert.deepEqual(outcomes, [true, true, true, true]);
});

test("a connection lost while the gate waits for its name: the wait starts over on the next one, within the bound", async () => {
  const fake = fakeEngine();
  const outcomes: Outcome[] = [];
  const stepped = await onTestClock(
    Effect.gen(function* lostMeanwhile() {
      yield* probe(workerOn(fake, yield* nameGate(fake.client)), outcomes);
      yield* until(fake, "the gate asks", () => fake.engine.lists > 0);
      fake.engine.state = "reconnecting";
      yield* steps(fake, 10);
      fake.reopen();
      fake.engine.released = true;
      const from = fake.engine.now;
      yield* until(fake, "the answer", () => outcomes.length > 0);
      return (fake.engine.now - from) / 5;
    })
  );
  assert.deepEqual(outcomes, [true]);
  assert.ok(stepped < 100, `answered after ${stepped} steps of 5 ms`);
});

test("a named answer for the old connection that lands after a reconnect does not open the new one", async () => {
  const fake = fakeEngine("by-hand");
  const outcomes: Outcome[] = [];
  await onTestClock(
    Effect.gen(function* lateAnswer() {
      yield* probe(workerOn(fake, yield* nameGate(fake.client)), outcomes);
      yield* until(fake, "the first list", () => fake.pending.length === 1);
      fake.reopen();
      // The first connection's list answers named, before the gate's next poll sees the reopen.
      fake.pending[0]?.resolve(NAMED_LIST);
      yield* until(
        fake,
        "a list for the new connection",
        () => fake.pending.length === 2
      );
      yield* steps(fake, 10);
      assert.equal(fake.engine.probes, 0, "the call waits for the new name");
      fake.engine.released = true;
      fake.pending[1]?.resolve(NAMED_LIST);
      yield* until(fake, "the answer", () => outcomes.length > 0);
    })
  );
  assert.deepEqual(outcomes, [true]);
});

test("many calls waiting at once share one poll", async () => {
  const fake = fakeEngine();
  const outcomes: Outcome[] = [];
  await onTestClock(
    Effect.gen(function* manyWaiting() {
      const worker = workerOn(fake, yield* nameGate(fake.client));
      for (let i = 0; i < 20; i += 1) {
        yield* probe(worker, outcomes);
      }
      yield* steps(fake, 20);
      assert.equal(fake.engine.probes, 0);
      assert.ok(
        fake.engine.lists <= 21,
        `${fake.engine.lists} list calls in 20 polls`
      );
      fake.engine.released = true;
      yield* until(fake, "every answer", () => outcomes.length === 20);
    })
  );
  assert.ok(outcomes.every((outcome) => outcome === true));
});

test("a list that fails for a passing reason is asked again, and the gate stays on", async () => {
  const fake = fakeEngine("fails-once");
  const outcomes: Outcome[] = [];
  const codes: NameGateCode[] = [];
  await onTestClock(
    Effect.gen(function* transient() {
      const gate = yield* nameGate(fake.client);
      yield* noticed(gate, codes);
      yield* probe(workerOn(fake, gate), outcomes);
      yield* until(fake, "a second list", () => fake.engine.lists > 1);
      assert.equal(fake.engine.probes, 0, "the call still waits");
      fake.engine.released = true;
      yield* until(fake, "the answer", () => outcomes.length > 0);
    })
  );
  assert.deepEqual(outcomes, [true]);
  assert.deepEqual(codes, []);
});

test("a call whose timeout runs out while held fails with TIMEOUT and is never sent", async () => {
  const fake = fakeEngine();
  const outcomes: Outcome[] = [];
  await onTestClock(
    Effect.gen(function* shortTimeout() {
      yield* probe(
        workerOn(fake, yield* nameGate(fake.client)),
        outcomes,
        "100 millis"
      );
      yield* until(fake, "the failure", () => outcomes.length > 0);
    })
  );
  assert.deepEqual(outcomes, ["TIMEOUT"]);
  assert.equal(fake.engine.probes, 0);
  assert.equal(fake.engine.now, 100);
});

test("the time a call was held is taken off the timeout it carries", async () => {
  const fake = fakeEngine();
  const outcomes: Outcome[] = [];
  await onTestClock(
    Effect.gen(function* heldTime() {
      yield* probe(
        workerOn(fake, yield* nameGate(fake.client)),
        outcomes,
        "1 second"
      );
      yield* steps(fake, 40);
      fake.engine.released = true;
      yield* until(fake, "the answer", () => outcomes.length > 0);
    })
  );
  const [sent] = fake.sent;
  assert.ok(sent !== undefined && sent.at > 0);
  assert.equal(sent.timeoutMs, 1000 - sent.at);
});

test("an invocation the engine sends is answered while outbound calls wait for the name", async () => {
  const fake = fakeEngine();
  const handled = await onTestClock(
    Effect.gen(function* incoming() {
      const worker = workerOn(fake, yield* nameGate(fake.client));
      yield* probe(worker, []);
      yield* until(fake, "the gate asks", () => fake.engine.lists > 0);
      yield* worker.register(
        "caller::echo",
        async (payload) => await Promise.resolve(payload),
        {
          description: "Echoes.",
          request_format: {},
          response_format: {},
        }
      );
      const echo = fake.handlers.get("caller::echo");
      assert.ok(echo !== undefined);
      const answer = yield* Effect.promise(async () => await echo({ n: 1 }));
      assert.equal(fake.engine.probes, 0, "the outbound call still waits");
      return answer;
    })
  );
  assert.deepEqual(handled, { n: 1 });
});

test("when the name never shows, the call goes after the bound, with one notice", async () => {
  const fake = fakeEngine();
  const outcomes: Outcome[] = [];
  const codes: NameGateCode[] = [];
  await onTestClock(
    Effect.gen(function* unlisted() {
      const gate = yield* nameGate(fake.client);
      yield* noticed(gate, codes);
      yield* probe(workerOn(fake, gate), outcomes);
      yield* until(fake, "the answer", () => outcomes.length > 0);
    })
  );
  assert.deepEqual(outcomes, [false]);
  assert.deepEqual(codes, ["unlisted"]);
});

test("a refused list lets that connection's calls go at once; the next connection asks again", async () => {
  const fake = fakeEngine("refuses");
  const outcomes: Outcome[] = [];
  const codes: NameGateCode[] = [];
  await onTestClock(
    Effect.gen(function* refused() {
      const gate = yield* nameGate(fake.client);
      yield* noticed(gate, codes);
      const worker = workerOn(fake, gate);
      yield* probe(worker, outcomes);
      yield* until(fake, "the answer", () => outcomes.length === 1);
      fake.reopen();
      yield* probe(worker, outcomes);
      yield* until(fake, "the second answer", () => outcomes.length === 2);
      yield* until(fake, "two notices", () => codes.length === 2);
    })
  );
  assert.equal(fake.engine.lists, 2);
  assert.deepEqual(codes, ["refused", "refused"]);
});

test("an SDK without a connection count: nothing is held, and the gate says so once", async () => {
  const fake = fakeEngine();
  const { connectionEpoch: _dropped, ...withoutCount } = fake.client;
  const outcomes: Outcome[] = [];
  const codes: NameGateCode[] = [];
  await onTestClock(
    Effect.gen(function* unavailable() {
      const gate = yield* nameGate(withoutCount);
      yield* noticed(gate, codes);
      yield* probe(
        fromClient(withoutCount, {
          name: "caller",
          named: gate,
          reconnects: Stream.never,
          shutdownGrace: Duration.zero,
        }),
        outcomes
      );
      yield* until(fake, "the answer", () => outcomes.length > 0);
    })
  );
  assert.deepEqual(outcomes, [false]);
  assert.equal(fake.engine.lists, 0);
  assert.deepEqual(codes, ["unavailable"]);
});

test("start is bounded: an engine that never takes the connection, or never answers the list", async () => {
  const away = fakeEngine();
  away.engine.state = "connecting";
  const slow = fakeEngine("hangs");
  const [offline, unanswered] = await onTestClock(
    Effect.gen(function* bounded() {
      const gates = [
        yield* nameGate(away.client),
        yield* nameGate(slow.client),
      ];
      const waits = yield* Effect.forkChild(
        Effect.all(
          gates.map((gate) => gate.ready("3 seconds")),
          { concurrency: "unbounded" }
        )
      );
      yield* TestClock.adjust("3 seconds");
      return yield* Fiber.join(waits);
    })
  );
  assert.equal(offline, false);
  assert.equal(unanswered, false);
});

test("with no call waiting, the gate stops polling through an outage, and the next call starts it", async () => {
  const fake = fakeEngine();
  const outcomes: Outcome[] = [];
  await onTestClock(
    Effect.gen(function* idleOutage() {
      const worker = workerOn(fake, yield* nameGate(fake.client));
      fake.engine.state = "reconnecting";
      yield* probe(worker, outcomes, "100 millis");
      yield* until(fake, "the timeout", () => outcomes.length === 1);
      yield* steps(fake, 2);
      const { checks } = fake.engine;
      yield* steps(fake, 50);
      assert.equal(
        fake.engine.checks,
        checks,
        "no polling with no call waiting"
      );

      yield* probe(worker, outcomes);
      yield* until(fake, "polling again", () => fake.engine.checks > checks);
      fake.reopen();
      fake.engine.released = true;
      yield* until(fake, "the answer", () => outcomes.length === 2);
    })
  );
  assert.deepEqual(outcomes, ["TIMEOUT", true]);
});

test("on an open connection the name wait runs to its bound, whether or not a call still waits", async () => {
  const fake = fakeEngine();
  const outcomes: Outcome[] = [];
  const notices: { readonly code: NameGateCode; readonly at: number }[] = [];
  await onTestClock(
    Effect.gen(function* boundedOnce() {
      const gate = yield* nameGate(fake.client);
      yield* Effect.forkChild(
        Stream.runForEach(gate.notices, ({ code }) =>
          Effect.sync(() => {
            notices.push({ at: fake.engine.now, code });
          })
        )
      );
      const worker = workerOn(fake, gate);
      // The engine never lists the name. Calls of 1 s each, one after another.
      yield* probe(worker, outcomes, "1 second");
      yield* until(fake, "the first timeout", () => outcomes.length === 1);
      yield* probe(worker, outcomes, "1 second");
      yield* until(fake, "the second timeout", () => outcomes.length === 2);
      yield* until(fake, "the notice", () => notices.length > 0);
      yield* probe(worker, outcomes, "1 second");
      yield* until(fake, "the third answer", () => outcomes.length === 3);
    })
  );
  assert.deepEqual(outcomes, ["TIMEOUT", "TIMEOUT", false]);
  assert.deepEqual(notices, [{ at: 3000, code: "unlisted" }]);
  assert.equal(fake.engine.probes, 1, "only the call after the bound is sent");
});

test("the drain's reconnect count is the SDK's count of socket opens, less the first", () => {
  const fake = fakeEngine();
  const reconnects = reconnectsOf(fake.client, () => -1);
  assert.equal(reconnects(), 0);
  fake.reopen();
  assert.equal(reconnects(), 1);
  fake.reopen();
  assert.equal(reconnects(), 2);
  const { connectionEpoch: _dropped, ...withoutCount } = fake.client;
  assert.equal(reconnectsOf(withoutCount, () => 7)(), 7);
});

test("a worker without telemetry writes the gate's notice as one line", async () => {
  const fake = fakeEngine("refuses");
  const lines: string[] = [];
  await onTestClock(
    Effect.gen(function* untraced() {
      const gate = yield* nameGate(fake.client);
      yield* Layer.build(
        nameGateEvents("caller").pipe(
          Layer.provideMerge(
            untracedLogging({ name: "caller", version: "0.0.1" }, (line) => {
              lines.push(line);
            })
          ),
          Layer.provide(Layer.succeed(GateNotices, gate.notices))
        )
      );
      yield* probe(workerOn(fake, gate), []);
      yield* until(fake, "the line", () => lines.length > 0);
    })
  );
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /"name_gate":"refused"/u);
  assert.match(lines[0] ?? "", /"level":"warn"/u);
});

test("a private worker can keep failed searches and gate details off stderr", async () => {
  const lines: string[] = [];
  const marker = "synthetic-filter-marker";
  await Effect.runPromise(
    Effect.gen(function* notices() {
      yield* Effect.fail(marker).pipe(
        asUnit("test::search", { where: marker }),
        Effect.flip
      );
      yield* Effect.logWarning(marker).pipe(
        asUnit(NAME_GATE_ACTION, { iii: { name_gate: marker } })
      );
    }).pipe(
      Effect.provide(
        untracedLogging(
          { name: "private", version: "0.0.1", redactLocalEvents: true },
          (line) => {
            lines.push(line);
          }
        )
      )
    )
  );
  assert.deepEqual(lines, [
    '{"service":"private","notice":"invocation failed"}',
    '{"service":"private","notice":"name gate"}',
  ]);
});
