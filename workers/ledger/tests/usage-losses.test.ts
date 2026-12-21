import assert from "node:assert/strict";

import { test } from "vitest";

import { quarter } from "../src/contracts.ts";
import { day } from "../src/ingest.ts";
import { finalizedLosses } from "../src/usage-coverage.ts";

const first = day;
const through = first + 2 * quarter;
const start = through + quarter;
const slots = [first, first + quarter, through];
const progress = { generation: 5, first, next: start + quarter };
const prefix = {
  generation: 4,
  first,
  through,
  slots,
  opening: false,
  finalized: start,
  reconciled: true,
};
const opening = {
  ...prefix,
  first: start,
  through: start,
  opening: true,
  slots: [start],
  finalized: null,
};
const now = start + quarter;

test("finalization needs an exact prefix and its opening, independent of work in the opening", () => {
  const valid = [prefix, opening];
  assert.deepEqual([...finalizedLosses(valid, progress, now, 181)], slots);
  for (const ranges of [
    [prefix],
    [prefix, { ...opening, generation: 5 }],
    [prefix, { ...opening, first: start + quarter }],
    [prefix, { ...opening, through: start + quarter }],
    [prefix, opening, opening],
    [{ ...prefix, first: first - 1 }, opening],
    [{ ...prefix, first: through + quarter }, opening],
    [{ ...prefix, through: through + 1 }, opening],
    [
      { ...prefix, generation: 0 },
      { ...opening, generation: 0 },
    ],
    [{ ...prefix, slots: [] }, opening],
    [{ ...prefix, slots: [first, through] }, opening],
    [{ ...prefix, slots: [first, first + quarter] }, opening],
    [{ ...prefix, slots: [first - quarter, ...slots] }, opening],
    [{ ...prefix, finalized: start - 1 }, opening],
    [{ ...prefix, finalized: start + 0.5 }, opening],
    [{ ...prefix, finalized: now + 1 }, opening],
    [{ ...prefix, reconciled: false }, opening],
  ]) {
    assert.equal(finalizedLosses(ranges, progress, now, 181).size, 0);
  }
  for (const change of [
    { generation: 3 },
    { generation: 4.5 },
    { first: first + quarter },
    { next: start },
    { next: now + 2 * quarter },
    { first: 1 },
    { next: now + 1 },
  ]) {
    assert.equal(
      finalizedLosses(valid, { ...progress, ...change }, now, 181).size,
      0
    );
  }
  // The reservation follows the database clock even when Ledger is
  // just behind it at the boundary. Only finalization needs both clocks.
  assert.deepEqual(
    [
      ...finalizedLosses(
        valid,
        { ...progress, next: now + quarter },
        now - 1,
        181,
        now
      ),
    ],
    slots
  );
  const earlier = {
    ...opening,
    first: first - quarter,
    through: first - quarter,
    slots: [first - quarter],
  };
  assert.equal(
    finalizedLosses([earlier, ...valid], { ...progress, first: 0 }, now, 181)
      .size,
    0
  );
});

test("retention can trim only expired slots and never extends the receipt deadline", () => {
  const trimmed = [{ ...prefix, slots: slots.slice(1) }, opening];
  assert.equal(
    finalizedLosses(trimmed, progress, first + 181 * day, 181).size,
    0
  );
  assert.deepEqual(
    [...finalizedLosses(trimmed, progress, first + 181 * day + 1, 181)],
    slots.slice(1)
  );
  const late = [{ ...prefix, finalized: first + 30 * day + 1 }, opening];
  assert.equal(finalizedLosses(late, progress, first + 31 * day, 181).size, 0);
  for (const days of [29, 367, 30.5]) {
    assert.equal(
      finalizedLosses([prefix, opening], progress, now, days).size,
      0
    );
  }
});

test("an invalid adjoining reservation cannot validate an earlier range", () => {
  const subsequent = { ...opening, generation: 5, first: now, through: now };
  const cursor = { ...progress, next: now + 3 * quarter };
  for (const ranges of [
    [prefix, { ...opening, through: now }],
    [prefix, { ...opening, first: now, through: now }],
    [prefix, { ...opening, opening: false }, { ...subsequent, generation: 4 }],
    [prefix, opening, { ...subsequent, first: now + 1, through: now + 1 }],
    [prefix, opening, { ...subsequent, generation: 4.5 }],
    [
      prefix,
      opening,
      { ...subsequent, opening: false, first: now + quarter },
      { ...subsequent, first: now + quarter, through: now + quarter },
    ],
  ]) {
    assert.equal(
      finalizedLosses(ranges, cursor, now + 3 * quarter, 181).size,
      0
    );
  }
});
