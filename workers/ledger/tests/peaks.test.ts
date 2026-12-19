import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { test } from "vitest";

import { empty } from "../src/aggregate.ts";
import { quarter } from "../src/contracts.ts";
import type { SealedInterval } from "../src/peak-counts.ts";
import { completeWeeks, verifiedPair } from "../src/peaks.ts";
import { period } from "../src/queries.ts";

const zone = "Europe/Berlin";
const hour = 4 * quarter;
const week = 168 * hour;
const end = Date.UTC(2026, 11, 16, 23);
const first = end - 2 * week;
const writer = { pool: "example", owner: "writer", generation: 1 };
const key = { team: "one", provider: "example", model: "small" };
const group = (requests: number, model = key.model, team = key.team) => ({
  ...key,
  model,
  team,
  summary: { ...empty(), attempts: requests, requests, input: requests },
});
const sealed = (
  bucket: number,
  cells: SealedInterval["cells"] = []
): SealedInterval => {
  const safe = cells.filter((cell) => cell.summary.requests >= 3);
  const certificate = {
    bucket,
    poolSafe: safe.length > 0,
    segments: safe.length === cells.length,
    teams: [...new Set(safe.map((cell) => cell.team))],
    cells: safe.map(({ team, provider, model }) => ({ team, provider, model })),
  };
  const digest = createHash("sha256")
    .update(JSON.stringify({ cells, certificate }))
    .digest("hex");
  return { bucket, cells, certificate, digest };
};

const idle = (start = first) => {
  const rows = new Map<number, SealedInterval>();
  for (let bucket = start; bucket < start + 2 * week; bucket += quarter) {
    rows.set(bucket, sealed(bucket));
  }
  return rows;
};
const activeDays = (start = first) => {
  const rows = idle(start);
  for (let t = start; t < start + 2 * week; t += 24 * hour) {
    rows.set(t, sealed(t, [group(3)]));
  }
  return rows;
};
type Rows = ReturnType<typeof idle>;
const clearance = (rows: Rows, clearedAt = end) => ({
  ...writer,
  zone,
  clearedAt,
  expiresAt: clearedAt + week,
  seals: [...rows.values()].map(({ bucket, digest }) => ({
    bucket,
    digest: digest ?? "",
  })),
});
const compare = (rows: Rows) =>
  verifiedPair(rows, writer, zone, end, clearance(rows));

test("only complete Thursday through Wednesday weeks, no partial data or clock changes", () => {
  assert.equal(completeWeeks(end - 1, zone)?.at(-1)?.to, end - week);
  assert.equal(completeWeeks(end, zone)?.[0]?.from, first);
  assert.equal(completeWeeks(end + week - 1, zone)?.[0]?.from, first);
  assert.equal(completeWeeks(end + week, zone)?.[0]?.from, first + week);
  for (const instant of [
    Date.UTC(2026, 3, 2),
    Date.UTC(2026, 3, 9),
    Date.UTC(2026, 9, 29),
    Date.UTC(2026, 10, 5),
  ]) {
    assert.equal(completeWeeks(instant, zone), undefined);
  }
  assert.equal(compare(idle()), undefined);
  const rows = activeDays();
  assert.deepEqual(compare(rows), { previous: 3, current: 3 });
  const proof = clearance(rows);
  rows.delete(end - quarter);
  assert.equal(verifiedPair(rows, writer, zone, end, proof), undefined);
  assert.equal(compare(rows), undefined);
});

test("week maxima have no time labels and the overlapping week is immutable", () => {
  const rows = activeDays();
  rows.set(first, sealed(first, [group(3)]));
  rows.set(first + quarter, sealed(first + quarter, [group(3)]));
  rows.set(
    end - quarter,
    sealed(end - quarter, [group(4), group(3, "large", "two")])
  );
  const pinned = clearance(rows);
  const expected = { previous: 6, current: 7 };
  assert.deepEqual(compare(rows), expected);
  assert.deepEqual(
    verifiedPair(structuredClone(rows), writer, zone, end + week - 1, pinned),
    expected
  );
  const next = activeDays(first + week);
  for (const [bucket, row] of rows) {
    if (next.has(bucket)) {
      next.set(bucket, row);
    }
  }
  next.set(end, sealed(end, [group(4)]));
  const later = clearance(next, end + week);
  assert.deepEqual(verifiedPair(next, writer, zone, end + week, later), {
    previous: 7,
    current: 4,
  });
  rows.set(end - quarter, sealed(end - quarter, [group(8)]));
  assert.equal(verifiedPair(rows, writer, zone, end, pinned), undefined);
  next.set(end - quarter, sealed(end - quarter, [group(8)]));
  assert.equal(verifiedPair(next, writer, zone, end + week, later), undefined);
});

test("subtracting a peak from a released day must not expose a smaller hour", () => {
  const rows = activeDays();
  rows.set(first, sealed(first, [group(8)]));
  rows.set(first + hour, sealed(first + hour, [group(1)]));
  const daily = period(
    [{ from: first, to: first + 24 * hour }],
    rows,
    null,
    true
  );
  assert.equal(daily.state, "complete");
  assert.equal(daily.pool?.requests, 9);
  assert.equal(compare(rows), undefined);
  // Even if the pooled hour is large, all its team/model intersections must qualify.
  rows.set(
    first + hour,
    sealed(first + hour, [group(3), group(2, "rare", "other")])
  );
  assert.equal(compare(rows), undefined);
  rows.set(first + hour, sealed(first + hour, [group(6), group(1, "rare")]));
  assert.equal(compare(rows), undefined);
  const repeated = sealed(first + hour, [group(999)]);
  rows.set(first + hour, {
    ...repeated,
    certificate: { bucket: first + hour, poolSafe: false, teams: [] },
  });
  assert.equal(compare(rows), undefined);
});

test("retry attempts, missing cell witnesses, malformed counts and conflicting seals suppress the pair", () => {
  const rows = activeDays();
  rows.set(end - quarter, sealed(end - quarter, [group(4)]));
  const active = sealed(first, [group(5)]);
  const retry = group(5);
  retry.summary.attempts += 1;
  for (const row of [
    sealed(first, [retry]),
    sealed(first, [group(-1)]),
    sealed(first, [group(3.5)]),
    sealed(first, [group(4), group(4)]),
    { ...active, certificate: { ...active.certificate, cells: [] } },
    {
      ...active,
      certificate: { ...active.certificate, bucket: first + quarter },
    },
    { ...active, certificate: { ...active.certificate, segments: false } },
    { ...active, certificate: { ...active.certificate, teams: [] } },
  ]) {
    rows.set(first, row);
    assert.equal(compare(rows), undefined);
  }
});

test("a fresh approval for this pool, writer and reporting calendar is indispensable", () => {
  const rows = activeDays();
  rows.set(first, sealed(first, [group(4)]));
  rows.set(end - quarter, sealed(end - quarter, [group(4)]));
  assert.deepEqual(compare(rows), { previous: 4, current: 4 });
  const approval = clearance(rows);
  for (const refused of [
    undefined,
    { ...approval, zone: "UTC" },
    { ...approval, pool: "other" },
    { ...approval, owner: "former" },
    { ...approval, generation: 2 },
    { ...approval, clearedAt: end - 1 },
    { ...approval, clearedAt: end + 1 },
    { ...approval, expiresAt: end },
    { ...approval, seals: approval.seals.toReversed() },
  ]) {
    assert.equal(verifiedPair(rows, writer, zone, end, refused), undefined);
  }
});

test("one certified quarter cannot certify its neighbour in the same hour", () => {
  const rows = activeDays();
  rows.set(first + quarter, sealed(first + quarter, [group(1)]));
  assert.equal(compare(rows), undefined);
  const qualified = sealed(first + quarter, [group(4)]);
  rows.set(first + quarter, {
    ...qualified,
    certificate: { ...qualified.certificate, poolSafe: false },
  });
  assert.equal(compare(rows), undefined);
  rows.set(first + quarter, qualified);
  assert.deepEqual(compare(rows), { previous: 7, current: 3 });
});

test("an idle day, failed request or unknown usage outside the maximum withholds both peaks", () => {
  const rows = activeDays();
  rows.set(first, sealed(first, [group(10)]));
  const other = first + 24 * hour;
  rows.set(other, sealed(other));
  assert.equal(compare(rows), undefined);
  for (const change of [
    { input: null },
    { input: 0 },
    { input: -1 },
    { output: 1.5 },
    { failures: 1 },
    { blocked: 1 },
    { throttles: 1 },
  ]) {
    const cell = group(3);
    rows.set(
      other,
      sealed(other, [{ ...cell, summary: { ...cell.summary, ...change } }])
    );
    assert.equal(compare(rows), undefined);
  }
});

test("clearance must supply only the ordered commitments for both entire weeks", () => {
  const rows = activeDays();
  const proof = clearance(rows);
  const [firstPin] = proof.seals;
  assert.ok(firstPin);
  for (const seals of [
    proof.seals.slice(1),
    [...proof.seals, firstPin],
    [firstPin, ...proof.seals.slice(0, -1)],
    [{ ...firstPin, digest: "invalid" }, ...proof.seals.slice(1)],
    [{ ...firstPin, extra: true }, ...proof.seals.slice(1)],
  ]) {
    assert.equal(
      verifiedPair(rows, writer, zone, end, { ...proof, seals }),
      undefined
    );
  }
});

test("a malformed interval cannot stand in for an observed idle quarter", () => {
  const rows = activeDays();
  const bucket = end - quarter;
  const row = sealed(bucket);
  Object.assign(row, { cells: "" });
  rows.set(bucket, row);
  assert.equal(compare(rows), undefined);
});
