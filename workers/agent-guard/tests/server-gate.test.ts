import assert from "node:assert/strict";

import { Effect, Ref, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { status } from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { guard, hold, pattern, release } from "./server-guard.ts";

const saved = {
  never: ["notes::erase"],
  default_mode: "manual",
  rules: ["notes::read"],
};
const report = call(status, {});

test("hold and release use the person's latest settings before each write", async () => {
  const worker = guard();
  const saveAfterRead = (value: Schema.Json) => {
    let first = true;
    return (operation: "read" | "write") => {
      if (operation !== "read" || !first) {
        return Effect.void;
      }
      first = false;
      return Ref.set(worker.entry, value);
    };
  };
  const definition = { holdServersAlsoIn: ["other"] };
  await worker.run(hold, {
    definition,
    afterGate: saveAfterRead({ ...saved, other: [pattern] }),
  });
  const held = { ...saved, other: [pattern], always_ask: [pattern] };
  assert.deepEqual(worker.stored(), held);
  const later = {
    ...held,
    never: ["chat::send", ...held.never],
    default_mode: "auto",
  };
  await worker.run(release, { definition, afterGate: saveAfterRead(later) });
  assert.deepEqual(worker.stored(), { ...later, always_ask: [] });
});

test("a competing save after a hold keeps its changes and the guard repairs only the lost pattern", async () => {
  const worker = guard();
  let writes = 0;
  const answer = await worker.run(hold, {
    definition: { holdServersAlsoIn: ["other"] },
    afterGate: (op) => {
      if (op === "write") {
        writes += 1;
      }
      if (op === "write" && writes === 1) {
        return Ref.set(worker.entry, {
          ...saved,
          always_ask: [pattern],
          other: [],
        });
      }
      return Effect.void;
    },
  });
  assert.equal(answer.added_to_gate, true);
  assert.equal(writes, 2);
  assert.deepEqual(worker.stored(), {
    ...saved,
    always_ask: [pattern],
    other: [pattern],
  });
  await worker.run(release);
  assert.deepEqual(worker.stored(), { ...saved, always_ask: [], other: [] });
});

test("a competing save after release keeps its changes and loses only the guard's pattern", async () => {
  const worker = guard();
  await worker.run(hold);
  let writes = 0;
  await worker.run(release, {
    afterGate: (op) => {
      if (op === "write") {
        writes += 1;
      }
      if (op === "write" && writes === 1) {
        return Ref.set(worker.entry, {
          ...saved,
          always_ask: ["notes::copy", pattern],
        });
      }
      return Effect.void;
    },
  });
  assert.equal(writes, 2);
  assert.deepEqual(worker.stored(), { ...saved, always_ask: ["notes::copy"] });
});

test.each(["hold", "release"])(
  "a competing save after every %s write stops after three tries",
  async (action) => {
    const worker = guard();
    if (action === "release") {
      await worker.run(hold);
    }
    let writes = 0;
    const afterGate = (op: "read" | "write") => {
      if (op === "read") {
        return Effect.void;
      }
      writes += 1;
      return Ref.set(worker.entry, {
        ...saved,
        always_ask: action === "hold" ? [] : [pattern],
      });
    };
    const error =
      action === "hold"
        ? await worker.run(Effect.flip(hold), { afterGate })
        : await worker.run(Effect.flip(release), { afterGate });
    assert.equal(error.code, "gate_unavailable");
    assert.match(
      error.message,
      action === "hold"
        ? /server is not held/u
        : /released.*gate may still ask/u
    );
    assert.equal(writes, 3);
    assert.equal(worker.read(), null);
    const current = await worker.run(report);
    assert.deepEqual(current.held_servers, []);
  }
);

test("the schema for saving lists excludes rules and never", () => {
  const schema = Schema.decodeUnknownSync(
    Schema.Struct({
      properties: Schema.Struct({
        holdServersAlsoIn: Schema.Struct({
          items: Schema.Json,
        }),
      }),
    })
  )(Schema.toJsonSchemaDocument(settings.schema).schema);
  assert.deepEqual(schema.properties.holdServersAlsoIn.items, {
    type: "string",
    allOf: [{ not: { enum: ["rules", "never"] } }],
  });
});

test.each([
  { names: ["rules"] },
  { names: ["never"] },
  { names: ["other", "rules"] },
  { names: ["never", "other"] },
])(
  "a stored list with $names cannot change the gate or hide other settings",
  async ({ names }) => {
    const worker = guard();
    const definition = Schema.decodeUnknownSync(
      Schema.toCodecJson(settings.schema)
    )({
      mode: "default_deny",
      deny: ["notes::*"],
      holdServersAlsoIn: names,
    });
    assert.deepEqual(definition.deny, ["notes::*"]);
    assert.equal(definition.mode, "default_deny");
    const error = await worker.run(Effect.flip(hold), { definition });
    assert.equal(error.code, "gate_unavailable");
    assert.equal(
      worker.calls.includes("approval-gate::configuration-id"),
      false
    );
    assert.equal(worker.calls.includes("configuration::get"), false);
    assert.deepEqual(worker.writes(), []);
  }
);
