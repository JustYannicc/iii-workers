// Settings against a stand-in for the SDK client and the configuration worker: no engine.
import assert from "node:assert/strict";

import {
  Duration,
  Effect,
  Fiber,
  Layer,
  PubSub,
  Schedule,
  Schema,
  Stream,
} from "effect";
import type { WideEvent } from "evlog";
import { initLoggerLayer, loggerLayer } from "evlog/effect";
import { InvocationError } from "iii-sdk";
import { test } from "vitest";

import { defineSettings, SecretRef, waitFor } from "../src/index.ts";
import { isRecord } from "../src/is-record.ts";
import { fromClient } from "../src/sdk-client.ts";
import { IIIWorker } from "../src/service.ts";
import { decodeSettings, settingsFormat } from "../src/settings-entry.ts";
import { at, guarded } from "./events.ts";
import { fakeSdk } from "./fake-sdk.ts";

const settings = defineSettings({
  description: "How the test worker greets.",
  schema: Schema.Struct({
    greeting: Schema.NonEmptyString.annotate({
      description: "The greeting word.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("Hello"))),
    retries: Schema.Int.pipe(Schema.withDecodingDefaultKey(Effect.succeed(3))),
  }),
});

const decode = (stored: unknown) =>
  Effect.runSync(
    Effect.result(decodeSettings(settings.schema, "test-worker", stored))
  );

test("the console's schema carries each field's description and default", () => {
  const format = settingsFormat(settings.schema, {
    greeting: "Hello",
    retries: 3,
  });
  assert.deepEqual(format.properties, {
    greeting: {
      default: "Hello",
      description: "The greeting word.",
      minLength: 1,
      type: "string",
    },
    retries: {
      default: 3,
      maximum: Number.MAX_SAFE_INTEGER,
      minimum: Number.MIN_SAFE_INTEGER,
      type: "integer",
    },
  });
  assert.equal(format.required, undefined);
});

test("a stored value wins, a missing field takes its default, an unknown field is ignored", () => {
  const empty = decode(null);
  assert.ok(empty._tag === "Success");
  assert.deepEqual(empty.success, { greeting: "Hello", retries: 3 });
  const older = decode({ greeting: "Hi", removed: true });
  assert.ok(older._tag === "Success");
  assert.deepEqual(older.success, { greeting: "Hi", retries: 3 });
  const refused = decode({ greeting: "" });
  assert.ok(refused._tag === "Failure");
  assert.equal(refused.failure._tag, "SettingsRejected");
});

test("a refused value is reported by its setting, without the keys and values stored", () => {
  const Limits = Schema.Struct({
    limits: Schema.Record(
      Schema.String,
      Schema.Int.check(
        Schema.makeFilter((limit) => limit < 1000 || `${limit} is too many`)
      )
    ),
  });
  const refused = (limit: number) => {
    const failed = Effect.runSync(
      Effect.flip(
        decodeSettings(Limits, "test", {
          limits: { "someone@example.com": limit },
        })
      )
    );
    return failed.reason;
  };
  assert.equal(refused(1.5), 'Expected an integer\n  at ["limits"]["…"]');
  assert.equal(refused(41_799), '… is too many\n  at ["limits"]["…"]');
});

test("SecretRef takes the names the secrets worker takes, and nothing else", () => {
  const isRef = Schema.is(SecretRef);
  const taken = [
    "secret://OPENAI_API_KEY",
    "env://OPENAI_API_KEY",
    "secret://a.b-c_d9",
    "secret://_x",
    "SECRET://X",
    "Env://X",
    `secret://A${"b".repeat(127)}`,
  ];
  const refused = [
    "OPENAI_API_KEY",
    "secret://",
    "secret://9x",
    "secret://-x",
    "secret://.x",
    "secret://a/b",
    "secret://has space",
    " secret://X",
    "secret://X\n",
    "vault://X",
    `secret://A${"b".repeat(128)}`,
  ];
  assert.deepEqual(taken.filter(isRef), taken);
  assert.deepEqual(refused.filter(isRef), []);
});

test("a SecretRef field shows its pattern in the console's schema", () => {
  const withRef = defineSettings({
    description: "x",
    schema: Schema.Struct({
      apiKey: SecretRef.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("secret://X"))
      ),
    }),
  });
  const format = settingsFormat(withRef.schema, { apiKey: "secret://X" });
  const property = isRecord(format.properties)
    ? format.properties.apiKey
    : undefined;
  assert.ok(isRecord(property) && typeof property.pattern === "string");
  const pattern = new RegExp(property.pattern, "u");
  assert.ok(pattern.test("SECRET://a.b-c"));
  assert.ok(!pattern.test("secret://9x"));
});

const unavailable = (function_id: string) =>
  new InvocationError({
    code: "function_not_found",
    function_id,
    message: "Function not found",
  });

/** The configuration worker's store, behind a stand-in SDK client that can go away. */
const standIn = (sdkOptions: Parameters<typeof fakeSdk>[0] = {}) => {
  const store = new Map<string, unknown>();
  const reads: unknown[] = [];
  const events: WideEvent[] = [];
  const away = { ensure: false, get: false };
  const sdk = fakeSdk({
    ...sdkOptions,
    builtins: {
      "configuration::ensure": (payload) => {
        if (away.ensure) {
          throw unavailable("configuration::ensure");
        }
        assert.equal(payload.name, "Test Worker");
        assert.deepEqual(payload.metadata, { ui_form: "test-worker" });
        const id = String(payload.id);
        if (store.get(id) === undefined) {
          store.set(id, payload.initial_value);
          return { action: "seeded" };
        }
        return { action: "preserved" };
      },
      "configuration::get": (payload) => {
        reads.push(payload);
        if (away.get) {
          throw unavailable("configuration::get");
        }
        return { id: payload.id, value: store.get(String(payload.id)) };
      },
    },
  });
  const live = (reconnects: Stream.Stream<undefined>) =>
    settings.layer.pipe(
      Layer.provideMerge(
        Layer.succeed(
          IIIWorker,
          fromClient(sdk.client, {
            name: "test-worker",
            reconnects,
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
  /** Run `body` on a worker with these settings; `reconnect` says the connection came back. */
  const program = <A, E>(
    body: (tools: {
      readonly reconnect: Effect.Effect<void>;
    }) => Effect.Effect<A, E, Layer.Success<ReturnType<typeof live>>>
  ) =>
    Effect.gen(function* withSettings() {
      const reconnected = yield* PubSub.unbounded<undefined>();
      return yield* body({
        reconnect: PubSub.publish(reconnected, undefined).pipe(Effect.asVoid),
      }).pipe(Effect.provide(live(Stream.fromPubSub(reconnected))));
    });
  /** What the configuration worker's on-updated observer does after a set. */
  const notify = async (event_type = "configuration:updated") =>
    await sdk.client.call({
      function_id: "test-worker::on-config-change",
      payload: {
        input: { event_type, id: "test-worker" },
        invocation_id: "on-updated-1",
        started_at_ms: 1,
      },
    });
  return { away, events, notify, program, reads, sdk, store };
};

/** Wait (real time) until `check` holds; only a hang reaches the bound. */
const eventually = <A, R>(
  read: Effect.Effect<A, never, R>,
  check: (value: A) => boolean
) =>
  read.pipe(
    Effect.repeat({ schedule: Schedule.spaced(10), until: check }),
    Effect.timeout("30 seconds")
  );

/** Wait until the start sequence has read the entry once (its event is out). */
const started = (events: readonly WideEvent[]) =>
  eventually(
    Effect.sync(() =>
      events.some(
        (event) =>
          at(event, "settings.trigger") === "start" &&
          event.outcome === "success"
      )
    ),
    (done) => done
  );

const greeting = <R>(
  get: Effect.Effect<{ readonly greeting: string }, never, R>
) => get.pipe(Effect.map((value) => value.greeting));

test("first boot seeds the defaults, reads the entry raw and observes its own entry", async () => {
  const tools = standIn();
  const value = await Effect.runPromise(
    tools.program(() =>
      Effect.gen(function* firstBoot() {
        // The start reads the entry and sets up the observer side by side: wait for both.
        yield* started(tools.events);
        yield* waitFor(
          "the observer of the entry",
          () => tools.sdk.observed.length === 2,
          { seen: () => tools.sdk.observed }
        );
        return yield* settings.get;
      })
    )
  );
  assert.deepEqual(value, { greeting: "Hello", retries: 3 });
  assert.deepEqual(tools.store.get("test-worker"), {
    greeting: "Hello",
    retries: 3,
  });
  // Read at start, and once more when the observer was active.
  await Effect.runPromise(
    waitFor("the read after observing", () => tools.reads.length === 2, {
      seen: () => tools.reads,
    })
  );
  assert.deepEqual(tools.reads, [
    { id: "test-worker", raw: true },
    { id: "test-worker", raw: true },
  ]);
  assert.deepEqual(tools.sdk.observed, [
    {
      source: {
        function_id: "ade::ui::asset",
        args: { kind: "form", path: "test-worker/settings.js" },
      },
      target: "test-worker::settings-content",
    },
    {
      source: {
        capture: ["input", "caller"],
        filters: { "input.id": { $eq: "test-worker" } },
        function_id: "configuration::on-updated",
      },
      target: "test-worker::on-config-change",
    },
  ]);
});

test("a change reaches readers once, a refused value keeps the last good one, events name keys not values", async () => {
  const { events, notify, program, store } = standIn();
  store.set("test-worker", { greeting: "Hi" });
  const seen = await Effect.runPromise(
    program(() =>
      Effect.gen(function* changesReachReaders() {
        yield* eventually(greeting(settings.get), (value) => value === "Hi");
        const heard: string[] = [];
        const collected = yield* settings.changes.pipe(
          Stream.map(({ greeting: word }) => word),
          Stream.tap((word) =>
            Effect.sync(() => {
              heard.push(word);
            })
          ),
          Stream.take(3),
          Stream.runCollect,
          Effect.forkChild
        );
        // A reader hears the current value first: only then does it hear what changes after.
        yield* waitFor("the reader to hear the current value", () =>
          heard.includes("Hi")
        );
        store.set("test-worker", { greeting: "Howdy" });
        yield* Effect.promise(async () => await notify());
        // The same value again: no change for readers.
        yield* Effect.promise(async () => await notify());
        store.set("test-worker", { greeting: 42 });
        const refused = yield* Effect.promise(async () => {
          try {
            await notify();
            return "applied";
          } catch (error) {
            return String(error);
          }
        });
        assert.match(refused, /SettingsRejected/u);
        assert.equal((yield* settings.get).greeting, "Howdy");
        store.set("test-worker", { greeting: "Hey", retries: 3 });
        yield* Effect.promise(async () => await notify());
        return yield* Fiber.join(collected);
      })
    ).pipe(Effect.orDie)
  );
  assert.deepEqual([...seen], ["Hi", "Howdy", "Hey"]);
  const reloads = events.filter(
    (event) => at(event, "settings.change.invocation") === "on-updated-1"
  );
  assert.deepEqual(
    reloads.map((event) => at(event, "settings.changed")),
    [["greeting"], [], undefined, ["greeting"]]
  );
  assert.equal(
    at(reloads[0], "settings.change.event"),
    "configuration:updated"
  );
  // No setting's value is ever on an event.
  assert.ok(!JSON.stringify(events).includes("Howdy"));
});

test("a change made between the first read and the observer becoming active is read", async () => {
  const active = Promise.withResolvers<undefined>();
  const { events, program, store } = standIn({
    observerReady: async () => {
      await active.promise;
    },
  });
  store.set("test-worker", { greeting: "First" });
  const word = await Effect.runPromise(
    program(() =>
      Effect.gen(function* observedLate() {
        yield* started(events);
        assert.equal((yield* settings.get).greeting, "First");
        // Changed while no observer was active yet: no notice reaches this worker.
        store.set("test-worker", { greeting: "Between" });
        active.resolve(undefined);
        return yield* eventually(
          greeting(settings.get),
          (value) => value === "Between"
        );
      })
    ).pipe(Effect.orDie)
  );
  assert.equal(word, "Between");
});

test("a change made while the connection was lost is read when it comes back", async () => {
  const { events, program, store } = standIn();
  const word = await Effect.runPromise(
    program(({ reconnect }) =>
      Effect.gen(function* afterReconnect() {
        yield* started(events);
        // Changed while this worker was away: no notice reached it.
        store.set("test-worker", { greeting: "Back" });
        yield* reconnect;
        return yield* eventually(
          greeting(settings.get),
          (value) => value === "Back"
        );
      })
    ).pipe(Effect.orDie)
  );
  assert.equal(word, "Back");
});

test("without the configuration worker the worker starts on the defaults, says so once, and converges", async () => {
  const { away, events, program, store } = standIn();
  store.set("test-worker", { greeting: "Stored" });
  away.ensure = true;
  away.get = true;
  const told = () =>
    events.filter((event) => at(event, "settings.defaults") === true);
  const word = await Effect.runPromise(
    program(() =>
      Effect.gen(function* convergeLater() {
        // Its first attempt failed and it said so: it runs on the defaults meanwhile.
        yield* waitFor(
          "the worker to say it runs on the defaults",
          () => told().length > 0
        );
        assert.equal((yield* settings.get).greeting, "Hello");
        away.ensure = false;
        away.get = false;
        return yield* eventually(
          greeting(settings.get),
          (value) => value === "Stored"
        );
      })
    ).pipe(Effect.orDie)
  );
  assert.equal(word, "Stored");
  assert.equal(told().length, 1);
  assert.equal(told()[0]?.failure, "SettingsUnavailable");
});

test("a read that fails for a passing reason is tried again", async () => {
  const { away, events, notify, program, reads, store } = standIn();
  const word = await Effect.runPromise(
    program(() =>
      Effect.gen(function* retryRead() {
        yield* started(events);
        away.get = true;
        store.set("test-worker", { greeting: "Later" });
        const before = reads.length;
        yield* Effect.promise(async () => {
          await notify().catch(() => {});
        });
        // Still away: the notice's read and at least one attempt after it have failed.
        yield* waitFor("a read tried again", () => reads.length >= before + 2, {
          seen: () => reads.length - before,
        });
        assert.equal((yield* settings.get).greeting, "Hello");
        away.get = false;
        return yield* eventually(
          greeting(settings.get),
          (value) => value === "Later"
        );
      })
    ).pipe(Effect.orDie)
  );
  assert.equal(word, "Later");
});

test("the reload function has typed input and output", async () => {
  const { program, sdk } = standIn();
  await Effect.runPromise(program(() => Effect.void));
  const registered = sdk.registrations.get("test-worker::on-config-change");
  const properties = at(registered, "request_format.properties");
  assert.ok(isRecord(properties));
  assert.deepEqual(
    Object.keys(properties).toSorted((a, b) => a.localeCompare(b)),
    ["activation_id", "caller", "input", "invocation_id", "started_at_ms"]
  );
  assert.equal(
    at(registered, "response_format.properties.changed.type"),
    "array"
  );
  // As iii's own workers mark theirs: default listings leave the hook out.
  assert.deepEqual(at(registered, "metadata"), guarded({ internal: true }));
});

test("a second settings declaration in one worker fails at start, saying why", async () => {
  const other = defineSettings({
    description: "Another.",
    schema: Schema.Struct({
      word: Schema.String.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("x"))
      ),
    }),
  });
  const sdk = fakeSdk({
    builtins: {
      "configuration::ensure": () => ({ action: "seeded" }),
      "configuration::get": (payload) => ({ id: payload.id, value: null }),
    },
  });
  const worker = fromClient(sdk.client, {
    name: "test-worker",
    reconnects: Stream.never,
    shutdownGrace: Duration.zero,
  });
  const both = Layer.mergeAll(settings.layer, other.layer).pipe(
    Layer.provideMerge(Layer.succeed(IIIWorker, worker)),
    Layer.provideMerge(initLoggerLayer({ drain: () => {}, silent: true }))
  );
  const exit = await Effect.runPromiseExit(Effect.scoped(Layer.build(both)));
  assert.ok(exit._tag === "Failure");
  assert.match(String(exit.cause), /declares settings twice/u);
  // As fixed values, two declarations never mix.
  const values = await Effect.runPromise(
    Effect.all([settings.get, other.get]).pipe(
      Effect.provide(
        Layer.mergeAll(
          settings.of({ greeting: "A", retries: 1 }),
          other.of({ word: "B" })
        )
      )
    )
  );
  assert.deepEqual(values, [{ greeting: "A", retries: 1 }, { word: "B" }]);
});

test("loaded says whether the stored value has been read: false while the configuration worker is away, true once it answers", async () => {
  const { away, events, program, reads } = standIn();
  away.get = true;
  const seen = await Effect.runPromise(
    program(() =>
      Effect.gen(function* loadedFollowsTheRead() {
        yield* waitFor("the first read, which fails", () => reads.length > 0, {
          seen: () => reads,
        });
        const before = yield* settings.loaded;
        away.get = false;
        // The start's read succeeds on its next try, and its event says so.
        yield* started(events);
        return { after: yield* settings.loaded, before };
      })
    ).pipe(Effect.orDie)
  );
  assert.deepEqual(seen, { after: true, before: false });
});

test("fixed settings for tests count as loaded", async () => {
  const loaded = await Effect.runPromise(
    settings.loaded.pipe(
      Effect.provide(settings.of({ greeting: "Hi", retries: 1 }))
    )
  );
  assert.equal(loaded, true);
});

test("required setup is marked without rejecting an empty initial value", () => {
  const schema = Schema.Struct({ vault: Schema.String });
  const format = settingsFormat(schema, { vault: "" }, ["vault"]);
  assert.equal(at(format, "properties.vault.x-required-for-use"), true);
  assert.equal(at(format, "properties.vault.default"), "");
  assert.equal(at(format, "properties.vault.minLength"), undefined);
});

test("form sections and warnings do not change which values the schema accepts", () => {
  const schema = Schema.Struct({
    address: Schema.String,
    names: Schema.Array(Schema.String),
  });
  const sections = [{ title: "Service", fields: ["names", "address"] }];
  const format = settingsFormat(schema, {}, [], {
    sections,
    readOnlyFields: ["names"],
    emptyWarnings: { address: "Clearing this stops the service." },
  });
  assert.deepEqual(format["x-sections"], sections);
  assert.deepEqual(format.properties, {
    names: { type: "array", items: { type: "string" }, readOnly: true },
    address: {
      type: "string",
      "x-empty-warning": "Clearing this stops the service.",
    },
  });
  assert.ok(Schema.is(schema)({ address: "", names: [] }));
});
