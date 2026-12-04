import assert from "node:assert/strict";
import { test } from "node:test";

import { cursorOf, markOf, readCursor } from "../src/cursor.ts";
import { selected } from "../src/shape.ts";
import { iso, parseWhen } from "../src/when.ts";
import { NOON } from "./harness.ts";

await test("a time is an ISO 8601 moment or date, or a span back from now", () => {
  assert.equal(parseWhen("2026-12-03T00:00:00Z", NOON), Date.UTC(2026, 11, 3));
  assert.equal(parseWhen("2026-12-03", NOON), Date.UTC(2026, 11, 3));
  // Without a zone a time is UTC, whatever zone the worker's machine is in.
  assert.equal(
    parseWhen("2026-12-04T18:10", NOON),
    Date.UTC(2026, 11, 4, 18, 10)
  );
  assert.equal(
    parseWhen("2026-12-04 18:10:05", NOON),
    Date.UTC(2026, 11, 4, 18, 10, 5)
  );
  assert.equal(
    parseWhen("2026-12-03T09:30:00+01:00", NOON),
    Date.UTC(2026, 11, 3, 8, 30)
  );
  assert.equal(parseWhen("30m", NOON), NOON - 30 * 60_000);
  assert.equal(parseWhen(" 24H ", NOON), NOON - 86_400_000);
  assert.equal(parseWhen("7 d", NOON), NOON - 7 * 86_400_000);
  assert.equal(parseWhen("1.5h", NOON), NOON - 5_400_000);
  assert.equal(parseWhen("2w", NOON), NOON - 14 * 86_400_000);
  assert.equal(parseWhen("now", NOON), NOON);
  for (const text of [
    "yesterday",
    "",
    "12",
    "18:10",
    "5 minutes",
    "2026-13-45",
    "2026-12-04T25:00",
    "h",
  ]) {
    assert.equal(parseWhen(text, NOON), undefined, text);
  }
  assert.equal(iso(NOON), "2026-12-04T12:00:00.000Z");
});

await test("a cursor continues the search it came from and no other", () => {
  const asked = {
    from: "24h",
    where: [{ equals: "failure", field: "outcome" }],
  };
  const mark = markOf(asked);
  const id = NOON * 1024 + 1023;
  assert.equal(readCursor(cursorOf(id, mark), mark), id);
  assert.equal(readCursor(cursorOf(0, mark), mark), 0);
  // The same question written with its keys in another order is the same search.
  assert.equal(
    markOf({ from: "24h", where: [{ field: "outcome", equals: "failure" }] }),
    mark
  );
  for (const other of [
    { ...asked, from: "48h" },
    { ...asked, to: "1h" },
    { ...asked, where: [{ equals: "success", field: "outcome" }] },
    { from: "24h" },
  ]) {
    assert.equal(readCursor(cursorOf(id, mark), markOf(other)), "foreign");
  }
  for (const text of ["", "abc", "not a cursor!", `-${mark}`, `zz-${mark}x`]) {
    assert.equal(readCursor(text, mark), "malformed", text);
  }
});

await test("select keeps the named fields where they sit and nothing else", () => {
  const event = {
    error: { message: "declined", name: "Declined" },
    order: { id: 7, lines: [{ sku: "a" }] },
    outcome: "failure",
  };
  assert.deepEqual(selected(event, ["order", "error.message", "missing.x"]), {
    error: { message: "declined" },
    order: { id: 7, lines: [{ sku: "a" }] },
  });
  assert.deepEqual(selected(event, []), {});
});
