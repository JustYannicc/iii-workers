// How settings start: invocations say they ran on the defaults until the entry was read, a worker
// may wait for it, a configuration worker that is away is asked less and less often, and a
// refusal is said and never retried for ever.
import assert from "node:assert/strict";

import { Duration, Effect, Layer, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { initLoggerLayer, loggerLayer } from "evlog/effect";
import { InvocationError } from "iii-sdk";
import { test } from "vitest";

import {
  defineFunction,
  defineSettings,
  implement,
  serve,
  waitFor,
} from "../src/index.ts";
import type { SdkClient } from "../src/sdk-client.ts";
import { fromClient } from "../src/sdk-client.ts";
import { IIIWorker } from "../src/service.ts";
import { classify } from "../src/settings-entry.ts";
import { at } from "./events.ts";
import { fakeSdk } from "./fake-sdk.ts";
import { settle } from "./sessions.ts";

const schema = Schema.Struct({
  limit: Schema.Int.pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
});
const loose = defineSettings({ description: "Limits.", schema });
const patient = defineSettings({
  description: "Limits.",
  schema,
  wait: "1 second",
});

const ping = defineFunction({
  description: "Answers with the current limit.",
  id: "test::ping",
  input: Schema.Struct({}),
  output: Schema.Struct({ limit: Schema.Int }),
});
const pingWith = (settings: typeof loose) =>
  implement(ping, () =>
    settings.get.pipe(Effect.map(({ limit }) => ({ limit })))
  );

const refused = (function_id: string, code: string) =>
  new InvocationError({
    code,
    function_id,
    message: `${code} for this worker`,
  });

/** A worker serving test::ping on `settings`, with a configuration worker made of `builtins`. */
const harness = (options: {
  readonly settings: typeof loose;
  readonly builtins: Record<
    string,
    (payload: Record<string, unknown>) => unknown
  >;
  readonly observe?: SdkClient["observe"];
}) => {
  const events: WideEvent[] = [];
  const sdk = fakeSdk({ builtins: options.builtins });
  const client: SdkClient =
    options.observe === undefined
      ? sdk.client
      : { ...sdk.client, observe: options.observe };
  const layer = serve(pingWith(options.settings)).pipe(
    Layer.provide(options.settings.layer),
    Layer.provideMerge(
      Layer.succeed(
        IIIWorker,
        fromClient(client, {
          name: "test-worker",
          reconnects: Stream.never,
          shutdownGrace: Duration.zero,
        })
      )
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        initLoggerLayer({
          drain: ({ event }) => {
            events.push(event);
          },
          silent: true,
        }),
        loggerLayer()
      )
    )
  );
  const call = Effect.promise(
    async () => await sdk.client.call({ function_id: ping.id, payload: {} })
  );
  const status = Effect.promise(
    async () =>
      await sdk.client.call({
        function_id: "test-worker::settings-status",
        payload: {},
      })
  );
  return { call, events, layer, status };
};

/** An observer handle's promise that settles, or fails with `error`. */
const settled = async () => {
  await Promise.resolve();
};
const failing = (error: Error) => async () => {
  await settled();
  throw error;
};

const pings = (events: readonly WideEvent[]) =>
  events.filter((event) => event.action === ping.id);

const stored = (value: unknown) => ({
  "configuration::ensure": () => ({ action: "preserved" }),
  "configuration::get": (payload: Record<string, unknown>) => ({
    id: payload.id,
    value,
  }),
});

test("every invocation says it ran on the defaults until the stored settings were read", async () => {
  let reachable = false;
  const { call, events, layer } = harness({
    builtins: {
      ...stored({ limit: 3 }),
      "configuration::get": (payload) => {
        if (!reachable) {
          throw refused("configuration::get", "function_not_found");
        }
        return { id: payload.id, value: { limit: 3 } };
      },
    },
    settings: loose,
  });
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* beforeAndAfter() {
        yield* Layer.build(layer);
        yield* call;
        yield* call;
        reachable = true;
        // The start's read is tried again until it is read; its event says when.
        yield* waitFor(
          "the stored settings to be read",
          () =>
            events.some(
              (event) =>
                at(event, "settings.trigger") === "start" &&
                event.outcome === "success"
            ),
          { seen: () => events.map((event) => at(event, "settings")) }
        );
        yield* call;
      })
    )
  );
  assert.deepEqual(
    pings(events).map((event) => at(event, "settings.defaults")),
    [true, true, undefined]
  );
});

test("a worker that waits serves nothing until the settings were read", async () => {
  const { call, events, layer } = harness({
    builtins: stored({ limit: 3 }),
    settings: patient,
  });
  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* waited() {
        yield* Layer.build(layer);
        return yield* call;
      })
    )
  );
  assert.deepEqual(result, { limit: 3 });
  assert.equal(at(pings(events)[0], "settings.defaults"), undefined);
});

test("a worker that waits starts on the defaults once the deadline passed", async () => {
  const { call, events, layer } = harness({
    builtins: {
      "configuration::ensure": () => {
        throw refused("configuration::ensure", "TIMEOUT");
      },
      "configuration::get": () => {
        throw refused("configuration::get", "TIMEOUT");
      },
    },
    settings: patient,
  });
  const started = Date.now();
  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* deadline() {
        yield* Layer.build(layer);
        return yield* call;
      })
    )
  );
  assert.ok(Date.now() - started >= 1000);
  assert.deepEqual(result, { limit: 10 });
  assert.equal(at(pings(events)[0], "settings.defaults"), true);
});

test("an away configuration worker is asked less and less often", async () => {
  let reads = 0;
  const { layer } = harness({
    builtins: {
      "configuration::ensure": () => ({ action: "seeded" }),
      "configuration::get": () => {
        reads += 1;
        throw refused("configuration::get", "function_not_found");
      },
    },
    settings: loose,
  });
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* tenMinutes() {
        yield* Layer.build(layer);
        for (let minute = 0; minute < 10; minute += 1) {
          yield* TestClock.adjust("1 minute");
          yield* settle;
        }
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  // Every 2 seconds would be 300; doubling up to once a minute is about 15.
  assert.ok(reads > 5 && reads < 20, `${reads} reads`);
});

test("error codes are refusals in any case", () => {
  assert.equal(
    classify("e", { code: "invalid_input", message: "" })._tag,
    "SettingsRejected"
  );
  assert.equal(
    classify("e", { code: "Forbidden", message: "" })._tag,
    "SettingsRejected"
  );
  assert.equal(
    classify("e", { code: "TIMEOUT", message: "" })._tag,
    "SettingsUnavailable"
  );
});

test("a refused ensure and a refused observer are said, not retried, and the entry is still read", async () => {
  let observers = 0;
  const { call, events, layer } = harness({
    builtins: {
      ...stored({ limit: 3 }),
      "configuration::ensure": () => {
        throw refused("configuration::ensure", "FORBIDDEN");
      },
    },
    observe: (source) => {
      if (source.function_id === "ade::ui::asset") {
        return { dispose: settled, ready: settled };
      }
      observers += 1;
      return {
        dispose: settled,
        ready: failing(refused("configuration::on-updated", "FORBIDDEN")),
      };
    },
    settings: loose,
  });
  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* refusedStart() {
        yield* Layer.build(layer);
        yield* waitFor("the observer to be refused", () => observers >= 1);
        return yield* call;
      })
    )
  );
  assert.deepEqual(result, { limit: 3 });
  assert.equal(observers, 1);
  const told = events.filter(
    (event) => at(event, "settings.defaults") === true
  );
  assert.deepEqual(
    told
      .filter((event) => event.action !== ping.id)
      .map((event) => [at(event, "settings.step"), event.failure]),
    [
      ["ensure", "SettingsRejected"],
      ["observe", "SettingsRejected"],
    ]
  );
});

test("an observer that failed leaves no handle behind", async () => {
  let attempts = 0;
  let disposed = 0;
  const { layer } = harness({
    builtins: stored({ limit: 3 }),
    observe: (source) => {
      if (source.function_id === "ade::ui::asset") {
        return { dispose: settled, ready: settled };
      }
      attempts += 1;
      const attempt = attempts;
      return {
        dispose: async () => {
          disposed += 1;
          await settled();
        },
        ready:
          attempt <= 2
            ? failing(refused("configuration::on-updated", "TIMEOUT"))
            : settled,
      };
    },
    settings: loose,
  });
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* failingObserver() {
        yield* Layer.build(layer);
        for (let second = 0; second < 10; second += 1) {
          yield* TestClock.adjust("1 second");
          yield* settle;
        }
        // Two failed, one active: only the failed ones are gone while the worker runs.
        assert.equal(attempts, 3);
        assert.equal(disposed, 2);
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
});

test("status tracks reads and calls without returning settings or the host value", async () => {
  const settings = defineSettings({
    description: "Limits.",
    operator: [
      {
        env: "PATH",
        title: "Search path",
        description: "Where to find commands.",
      },
    ],
    schema,
  });
  const { call, layer, status } = harness({
    builtins: stored({ limit: 44 }),
    settings,
  });
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* statusReport() {
        yield* Layer.build(layer);
        yield* call;
        const report = yield* status;
        assert.equal(at(report, "entry"), "test-worker");
        assert.deepEqual(at(report, "operator"), [
          {
            title: "Search path",
            description: "Where to find commands.",
            set: true,
          },
        ]);
        assert.equal(at(report, "lastCall.id"), ping.id);
        assert.equal(at(report, "lastCall.succeeded"), true);
        assert.equal(at(report, "limit"), undefined);
        assert.deepEqual(at(yield* status, "lastCall"), at(report, "lastCall"));
      })
    )
  );
});
