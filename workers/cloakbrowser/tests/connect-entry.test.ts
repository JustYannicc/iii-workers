// The declared entry an operator puts in connect's descriptions file says what the worker's own
// registration says, and is a declared entry connect can read.
import assert from "node:assert/strict";

import { DeclaredEntry } from "connect/contracts";
import { Schema } from "effect";
import { test } from "vitest";

import entry from "../connect-entry.json" with { type: "json" };
import { cloakbrowser, LICENCE_SECRET } from "../src/service.ts";

test("connect-entry.json is the registration, kept for this worker alone, held to CloakHQ's key shape", () => {
  const declared = Schema.decodeUnknownSync(DeclaredEntry)(entry);
  const { deliver, ...registered } = cloakbrowser.service;
  assert.deepEqual(declared.description, registered);
  assert.deepEqual(deliver, { secret: LICENCE_SECRET, worker: "cloakbrowser" });
  assert.deepEqual(declared.store_as, {
    readers: ["cloakbrowser"],
    secret: LICENCE_SECRET,
  });
  assert.equal(declared.owner, "cloakbrowser");
  // A key kept for this worker before connect had a row for it is connected without a paste.
  assert.equal(declared.kind, undefined);
  assert.equal(declared.takes_kept, true);
  assert.deepEqual(declared.value, {
    characters: "alphanumeric_dash",
    prefix: "cb_",
  });
});
