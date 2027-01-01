import assert from "node:assert/strict";

import { test } from "vitest";

import { toolQuery } from "../src/tool-query.ts";

test("only whole search terms change, including inside nested conditions", () => {
  assert.equal(
    toolQuery(
      "not ('me' in owners or 'a@example.com' in writers) and trashed = true"
    ),
    "not (owner = 'me' or 'a@example.com' in writers) and trashed = true"
  );
  assert.equal(
    toolQuery(
      "name = 'name in parents' and modifiedTime >= '2026-01-01T00:00:00' and trashed = false"
    ),
    "title = 'name in parents' and modifiedTime >= '2026-01-01T00:00:00Z' and trashed = false"
  );
  assert.equal(
    toolQuery("createdTime < '2026-01-01T00:00:00+03:00' and trashed = false"),
    "createdTime < '2026-01-01T00:00:00+03:00' and trashed = false"
  );
  assert.equal(toolQuery(undefined), "(trashed = true or trashed = false)");
});

test("a broken group, unsupported term or escaped backslash never becomes a different search", () => {
  for (const query of [
    "(name='a'",
    "name='x')",
    "name = 'a' and ( )",
    "fullText = 'title'",
    "'me' in organizers",
    "createdTime > viewedByMeTime",
    "name = 'x' or modifiedTime = 'y'",
    "name = 'a\\\\b'",
    "mimeType = 'a' or not",
    "name = 'a' extra",
  ]) {
    assert.equal(toolQuery(query), undefined, query);
  }
});
