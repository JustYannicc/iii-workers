// What a page bundles of `person-approval/line`: the very same, but for a `takesOnly` that adds nothing.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import type { WireSchema } from "iii-effect/contract";
import { test } from "vitest";

import * as asked from "../src/line-asked.ts";
import * as line from "../src/line.ts";
import * as page from "../src/takes-only-page.ts";

const Mail = Schema.Struct({ to: Schema.String });
const sending = (input: WireSchema<typeof Mail.Type>) =>
  defineFunction({
    description: "Sends it.",
    id: "test::send",
    input,
    onBehalf: "nobody_else",
    output: Schema.Struct({}),
  });

test("a page gets another takesOnly, and a worker the one that refuses", async () => {
  const { imports } = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({
        imports: Schema.Record(Schema.String, Schema.Json),
      })
    )
  )(await readFile(new URL("../package.json", import.meta.url), "utf-8"));
  assert.deepEqual(imports, {
    "#takes-only": {
      browser: "./src/takes-only-page.ts",
      default: "./src/takes-only.ts",
    },
  });
  assert.equal(line.takesOnly, asked.takesOnly);
  assert.deepEqual(Object.keys(page), ["takesOnly"]);
});

test("a page's takesOnly is the struct itself, and a call by either contract is written the same", () => {
  assert.equal(page.takesOnly(Mail), Mail);
  const call = { subject: "Hi", to: "ada" };
  for (const input of [page.takesOnly(Mail), line.takesOnly(Mail)]) {
    assert.deepEqual(
      Schema.encodeUnknownSync(sending(input).json.input)(call),
      { to: "ada" }
    );
  }
});
