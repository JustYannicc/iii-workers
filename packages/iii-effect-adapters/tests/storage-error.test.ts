import assert from "node:assert/strict";

import { test } from "vitest";

import { isNotInStorage, storageError } from "../src/storage-error.ts";

/** A failure as the engine hands it on from the storage worker. */
const said = (body: Readonly<Record<string, string>>) => ({
  code: "invocation_failed",
  message: `handler error: ${JSON.stringify(body)}`,
});

test("storage's own code is read from its JSON, behind the prefix the engine sends it with", () => {
  const gone = said({ bucket: "media", code: "OBJECT_NOT_FOUND", key: "a{b" });
  assert.deepEqual(storageError(gone), { code: "OBJECT_NOT_FOUND" });
  assert.ok(isNotInStorage(gone));
  assert.ok(isNotInStorage(said({ bucket: "x", code: "UNKNOWN_BUCKET" })));
  const away = said({ code: "BUCKET_UNAVAILABLE", stage: "auth" });
  assert.deepEqual(storageError(away), {
    code: "BUCKET_UNAVAILABLE",
    stage: "auth",
  });
  assert.ok(!isNotInStorage(away));
});

test("any other failure has the call's code, whatever its words say", () => {
  for (const message of [
    "no answer",
    "OBJECT_NOT_FOUND in a provider's sentence",
    "handler error: {broken",
    'handler error: {"message":"OBJECT_NOT_FOUND"}',
  ]) {
    const failed = { code: "TIMEOUT", message };
    assert.deepEqual(storageError(failed), { code: "TIMEOUT" }, message);
    assert.ok(!isNotInStorage(failed), message);
  }
});
