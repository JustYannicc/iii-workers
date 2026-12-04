import assert from "node:assert/strict";
import { test } from "node:test";

import { greet } from "../src/greet.ts";

await test("greets the given name", () => {
  assert.deepEqual(greet({ name: "Ada" }), { message: "Hello, Ada" });
});
