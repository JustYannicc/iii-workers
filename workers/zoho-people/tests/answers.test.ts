// A refusal Zoho writes inside a 200 keeps a permission code only from where the worker always read
// one: an error's own code, or a code at the top when it is a number. A check-in falls back to the
// web app's button on a permission code, so reading one anywhere else would let more refusals
// fall back than before.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import type { Schema } from "effect";
import { Effect } from "effect";
import { test } from "vitest";

import { readAnswer } from "../src/answers.ts";

const refusal = async (answer: Schema.Json) => {
  const base64 = Buffer.from(JSON.stringify(answer)).toString("base64");
  const failure = await Effect.runPromise(Effect.flip(readAnswer({ base64 })));
  return refusedWith(failure);
};

test("a permission code counts from an error's own code, as a number or as text", async () => {
  assert.deepEqual(
    await refusal({ response: { errors: { code: 7038 }, status: 1 } }),
    { code: "7038", status: 200 }
  );
  assert.deepEqual(
    await refusal({ response: { errors: [{ code: "9000" }], status: 1 } }),
    { code: "9000", status: 200 }
  );
});

test("a permission code at the top counts only as a number, as it always did", async () => {
  assert.deepEqual(await refusal({ code: 7037, status: 1 }), {
    code: "7037",
    status: 200,
  });
  // Text at the top was never read as a code: such an answer refuses, and nothing falls back.
  assert.deepEqual(await refusal({ code: "7037", response: { status: 1 } }), {
    code: "other",
    status: 200,
  });
});
