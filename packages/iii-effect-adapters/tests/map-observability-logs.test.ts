// Where Effect's logging lands in a served function, with no engine: `Effect.log*` and
// `annotateLogs` on the invocation's wide event, `withLogSpan` nowhere, a replaced logger taking
// the lines off the event, and `Redacted` as it arrives on the event.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Logger, Redacted } from "effect";
import { EvlogLogger } from "iii-effect";

import { invoke, linesOf } from "./support/map-obs-invoke.ts";

await test("Effect.log* and annotateLogs land on the invocation's one wide event", async () => {
  const { events } = await invoke(
    Effect.gen(function* logEverything() {
      yield* Effect.logInfo("loaded", 3, { items: ["a"] });
      yield* Effect.logWarning("retrying").pipe(
        Effect.annotateLogs({ provider: "stripe" })
      );
      yield* Effect.logDebug("dropped at the default minimum level");
    })
  );
  assert.equal(events.length, 1);
  const [event] = events;
  assert.ok(event !== undefined);
  assert.deepEqual(
    linesOf(event).map(({ level, message }) => [level, message]),
    [
      ["info", 'loaded 3 {"items":["a"]}'],
      ["warn", "retrying"],
    ]
  );
  // Annotations become fields of the event; a warning raises the event's level.
  assert.equal(event.provider, "stripe");
  assert.equal(event.level, "warn");
  assert.equal(event.outcome, "success");
});

await test("Effect.withLogSpan lands nowhere: neither the label nor its duration is on the event", async () => {
  const { events } = await invoke(
    Effect.logInfo("inside").pipe(Effect.withLogSpan("phase-label"))
  );
  const [event] = events;
  assert.ok(event !== undefined);
  assert.deepEqual(
    linesOf(event).map(({ message }) => message),
    ["inside"]
  );
  assert.ok(!JSON.stringify(event).includes("phase-label"));
});

const captured = () => {
  const seen: string[] = [];
  const logger = Logger.make(({ message }) => {
    seen.push(String(message));
  });
  return { logger, seen };
};

await test("Logger.layer replacing the loggers takes Effect.log* off the wide event; mergeWithExisting keeps both", async () => {
  const replaced = captured();
  const alone = await invoke(Effect.logInfo("to the other logger"), {
    around: Logger.layer([replaced.logger]),
  });
  const [lost] = alone.events;
  assert.ok(lost !== undefined);
  assert.deepEqual(linesOf(lost), []);
  assert.deepEqual(replaced.seen, ["to the other logger"]);

  const merged = captured();
  const both = await invoke(Effect.logInfo("to both"), {
    around: Logger.layer([merged.logger], { mergeWithExisting: true }),
  });
  const [kept] = both.events;
  assert.ok(kept !== undefined);
  assert.deepEqual(
    linesOf(kept).map(({ message }) => message),
    ["to both"]
  );
  assert.deepEqual(merged.seen, ["to both"]);
});

await test("Redacted on the wide event: {} through set, { label } when it has one, <redacted> in a log line", async () => {
  const value = "PLAINTEXT-redacted-0123";
  const { events } = await invoke(
    Effect.gen(function* showRedacted() {
      const bare = Redacted.make(value);
      const labelled = Redacted.make(value, { label: "secret://KEY" });
      (yield* EvlogLogger).set({ bare, labelled });
      yield* Effect.logInfo("logged", bare, labelled);
    })
  );
  const [event] = events;
  assert.ok(event !== undefined);
  assert.deepEqual(event.bare, {});
  assert.deepEqual(event.labelled, { label: "secret://KEY" });
  assert.deepEqual(
    linesOf(event).map(({ message }) => message),
    ['logged "<redacted>" "<redacted:secret://KEY>"']
  );
  assert.ok(!JSON.stringify(event).includes(value));
});
