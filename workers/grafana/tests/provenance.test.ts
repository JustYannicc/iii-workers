// A write of alerting leaves what it changes to be edited on Grafana's pages, as it was before: Grafana
// marks what comes in without the header as provisioned.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { TABLE } from "../src/api-table.ts";
import type { Entry } from "../src/api-table.ts";
import { apiSend } from "../src/contracts.ts";
import { callOf } from "./calls.ts";
import { allowed } from "./gate.ts";
import { ok } from "./harness.ts";
import { world } from "./there.ts";

type Json = typeof Schema.Json.Type;
const Fields = Schema.Record(Schema.String, Schema.Json);
type Row = typeof Fields.Type;
const isRows = Schema.is(Schema.Array(Fields));
const rowOf = Schema.decodeUnknownSync(Fields);

/** What a write is sent with while Grafana marks everything there as `provenance`. */
const sentWith = async (entry: Entry, provenance?: Json) => {
  const there = world();
  const marked = (one: Row): Row =>
    provenance === undefined ? one : { ...one, provenance };
  const ran = await allowed(apiSend, callOf(entry), (sent) => {
    if (sent.method !== "GET") {
      return ok({ message: "saved" });
    }
    const { body } = there(sent);
    return ok(isRows(body) ? body.map(marked) : marked(rowOf(body)));
  });
  return ran.failure ?? ran.changes[0]?.headers ?? "none";
};

const ALERTING = TABLE.filter(({ path }) =>
  path.startsWith("/api/v1/provisioning/")
);
const HEADER = { "x-disable-provenance": "true" };

test("what nobody marked stays unmarked, and what is marked is sent as marked", async () => {
  assert.equal(ALERTING.length, 8);
  for (const entry of ALERTING) {
    const name = `${entry.method} ${entry.path}`;
    const isNew = entry.method === "POST";
    /* oxlint-disable no-await-in-loop -- the gate holds one approval at a time. */
    assert.deepEqual(await sentWith(entry), HEADER, name);
    assert.deepEqual(await sentWith(entry, ""), HEADER, name);
    assert.deepEqual(
      await sentWith(entry, "api"),
      isNew ? HEADER : "none",
      name
    );
    // A file on Grafana's server is written over a change of what comes from it.
    assert.deepEqual(
      await sentWith(entry, "file"),
      isNew ? HEADER : "comes_from_a_file",
      name
    );
    // What the mark is cannot be told.
    assert.deepEqual(
      await sentWith(entry, 1),
      isNew ? HEADER : "not_found",
      name
    );
    /* oxlint-enable no-await-in-loop */
  }
});

test("no other write carries the header", async () => {
  const folder = TABLE.find(({ path }) => path === "/api/folders");
  assert.ok(folder !== undefined);
  assert.equal(await sentWith(folder), "none");
});
