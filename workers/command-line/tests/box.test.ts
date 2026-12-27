// The line to the program inside a tool's container, with small programs in its place.
import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { Effect, Fiber, Option } from "effect";

import { lineTo } from "../src/box.ts";

/** Says that it is done, reads nothing, and ends a little later. */
const DEAF = `
process.stdout.write('{"done":{"code":0,"cut":false,"stderr":"","stdout":""}}\\n');
setTimeout(() => {}, 1500);
`;

/** Writes a line without an end, from a process of its own that outlives it. */
const ENDLESS = `
const endless = \`
  const part = "x".repeat(2 ** 20);
  const write = () => process.stdout.write(part, () => setTimeout(write, 20));
  write();
  setTimeout(() => process.exit(), 10000);
\`;
require("node:child_process").spawn(process.execPath, ["-e", endless], {
  stdio: ["ignore", "inherit", "ignore"],
});
setTimeout(() => {}, 10000);
`;

it.live("a line without an end is read no further, whoever writes it", () =>
  Effect.gen(function* endless() {
    const line = yield* lineTo(process.execPath, ["-e", ENDLESS]);
    const next = yield* line.next.pipe(Effect.timeoutOption("7 seconds"));
    assert.deepEqual(next, Option.some("gone"));
  }).pipe(Effect.scoped)
);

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
