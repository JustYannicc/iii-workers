import assert from "node:assert/strict";

import type { Schema } from "effect";
import { test } from "vitest";

import {
  differenceReport,
  differences,
  readList,
  snapshotOf,
} from "./tool-schemas-reduce.ts";

const URL_OF = "https://tools.example.com/mcp/v1";
const listing = (inputSchema: typeof Schema.Json.Type, more = {}) =>
  readList({
    result: {
      tools: [{ description: "words", inputSchema, name: "send" }],
      ...more,
    },
  });

const schema = {
  $defs: { File: { description: "words", properties: {}, type: "object" } },
  properties: {
    // A field called as a word of JSON Schema is a field all the same.
    description: { description: "words", title: "words", type: "string" },
    files: { items: { $ref: "#/$defs/File" }, type: "array" },
    size: { enum: ["S", "L"], type: "string" },
  },
  required: ["size"],
  type: "object",
};

test("a snapshot keeps names, types, what is required and enums, and no words", () => {
  const snapshot = snapshotOf(URL_OF, listing(schema));
  assert.deepEqual(snapshot, {
    tools: {
      send: {
        input: {
          $defs: { File: { properties: {}, type: "object" } },
          properties: {
            description: { type: "string" },
            files: { items: { $ref: "#/$defs/File" }, type: "array" },
            size: { enum: ["S", "L"], type: "string" },
          },
          required: ["size"],
          type: "object",
        },
      },
    },
    url: URL_OF,
  });
});

test("a schema that asks what the check does not know is refused, not passed over", () => {
  for (const word of ["oneOf", "x-mcp-header", "minLength"]) {
    assert.throws(
      () =>
        snapshotOf(
          URL_OF,
          listing({ properties: { id: { type: "string", [word]: 1 } } })
        ),
      /send\/input\/properties\/id\/.*does not know/u
    );
  }
  assert.throws(
    () => snapshotOf(URL_OF, listing(schema, { nextCursor: "more" })),
    /in pages/u
  );
});

test("where a live list differs is said by place", () => {
  const before = snapshotOf(URL_OF, listing(schema));
  const live = snapshotOf(
    URL_OF,
    listing({
      ...schema,
      properties: { size: { enum: ["S"], type: "string" }, to: {} },
      required: ["size", "to"],
    })
  );
  assert.deepEqual(differences(before, before), []);
  const at = "/tools/send/input";
  assert.deepEqual(differences(before, live), [
    `${at}/properties/description: gone`,
    `${at}/properties/files: gone`,
    `${at}/properties/size/enum: changed`,
    `${at}/properties/to: new`,
    `${at}/required: changed`,
  ]);
});

test("a difference names the day Google published lists were read", () => {
  const changed = ["Drive lists a new tool"];
  assert.equal(differenceReport("2026-12-30", []), "");
  assert.equal(
    differenceReport("2026-12-30", changed),
    "Google tool table based on lists read on 2026-12-30.\nDrive lists a new tool\n"
  );
});
