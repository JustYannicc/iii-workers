// The line to the program inside a tool's container, with small programs in its place.
import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";

import { lineTo } from "../src/box.ts";

/** Says that it is done, reads nothing, and ends a little later. */
const DEAF = `
process.stdout.write('{"done":{"code":0,"cut":false,"stderr":"","stdout":""}}\\n');
setTimeout(() => {}, 1500);
`;

it.live("what the program inside leaves unread holds up who said it", () =>
  Effect.gen(function* deaf() {
    const line = yield* lineTo(process.execPath, ["-e", DEAF]);
    const telling = yield* Effect.forkChild(
      line.tell({
        answer: { body: "x".repeat(2 ** 20), headers: {}, id: 1, status: 200 },
      })
    );
    assert.notEqual(yield* line.next, "gone");
    assert.equal(telling.pollUnsafe(), undefined);
    assert.equal(yield* line.next, "gone");
    yield* Fiber.join(telling);
  }).pipe(Effect.scoped)
);
