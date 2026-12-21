import { createHash } from "node:crypto";

import { canonical } from "./canonical.ts";
import type { Coverage, Restart, Telemetry } from "./telemetry-shape.ts";

const quarter = 900_000;
const day = 86_400_000;

export const completeRestart = (data: Restart) =>
  data.counts.ranges === data.ranges.length &&
  data.counts.losses === data.losses.length &&
  data.counts.admissions === data.admissions.length;

// Compare both directions. Before the protocol started, a receipt had no
// corresponding admission row. Neither kind of row survives the 30-day sweep.
const reconciled = (data: Restart, telemetry: Telemetry, first: number) => {
  const receipts = telemetry.deliveries.filter((row) => row.bucket >= first);
  return (
    receipts.length === data.admissions.length &&
    data.admissions.every((row, i) => {
      const receipt = receipts[i];
      return (
        receipt?.state === "recorded" &&
        receipt.key === row.key &&
        receipt.bucket === row.bucket
      );
    })
  );
};

// Old cutoffs have one unmarked range. A split prefix always has its
// opening slot, even after pruning, since the later slot expires last.
const orderedRanges = (ranges: Restart["ranges"]) =>
  ranges.every((range, i) => {
    const previous = ranges[i - 1];
    if (
      previous &&
      ((range.opening === undefined) !== (previous.opening === undefined) ||
        range.generation < previous.generation ||
        (range.generation === previous.generation &&
          previous.opening !== false))
    ) {
      return false;
    }
    if (range.opening === false) {
      const opening = ranges[i + 1];
      return (
        opening?.opening === true &&
        opening.generation === range.generation &&
        opening.first === range.through + quarter
      );
    }
    return range.opening === undefined || range.first === range.through;
  });

type Range = Restart["ranges"][number];

const validRanges = (
  data: Restart,
  fence: number,
  intervalDays: number,
  pending: Range | undefined
) => {
  // A sweep may have removed the beginning of a range. Its end stays
  // pinned until the last covered quarter expires.
  const oldest = Math.ceil((fence - intervalDays * day) / quarter) * quarter;
  let next = data.cursor.first;
  let index = 0;
  for (const range of data.ranges) {
    if (
      range.generation > data.writer.generation ||
      range.first < next ||
      range.through < Math.max(oldest, range.first) ||
      (range !== pending &&
        (range.finalizedAt === null ||
          range.finalizedAt < range.through + quarter ||
          range.finalizedAt > fence ||
          range.finalizedAt > range.first + 30 * day))
    ) {
      return false;
    }
    for (
      let at = Math.max(oldest, range.first);
      at <= range.through;
      at += quarter
    ) {
      const row = data.losses[index];
      index += 1;
      if (
        row?.bucket !== at ||
        row.generation !== range.generation ||
        row.opening !== range.opening
      ) {
        return false;
      }
    }
    next = range.through + quarter;
  }
  return index === data.losses.length;
};

// Before the first whole tracked quarter there can be no restart
// history. A takeover with a reserved loss still needs reconciliation.
const cursorMatches = (
  data: Restart,
  fence: number,
  pending: Range | undefined
) => {
  const open = Math.floor(fence / quarter) * quarter;
  const { first, next } = data.cursor;
  return (
    pending !== undefined ||
    next === open ||
    (first === open + quarter &&
      next === first &&
      data.ranges.length === 0 &&
      data.losses.length === 0 &&
      data.admissions.length === 0)
  );
};

// A takeover reserves the opening quarter and advances the cursor in one
// transaction. The next writer can inherit that reservation until close.
const pendingOpening = (data: Restart, fence: number) => {
  const last = data.ranges.at(-1);
  const open = Math.floor(fence / quarter) * quarter;
  return last?.opening === true &&
    last.finalizedAt === null &&
    (last.through === open || last.through === open - quarter) &&
    data.cursor.next === last.through + quarter
    ? last
    : undefined;
};

const validStart = (
  firstBucket: number,
  first: number,
  cursor: Restart["cursor"]
) => first >= firstBucket && first === cursor.first && first <= cursor.next;

export const restartState = (
  expected: Restart | undefined,
  actual: Restart | undefined,
  coverage: Coverage,
  telemetry: Telemetry,
  fence: number,
  now: number
): "closed" | "pending" | "invalid" => {
  const first = coverage.restartFrom;
  if (!expected || !actual || first === undefined) {
    return !expected && !actual && first === undefined ? "closed" : "invalid";
  }
  const { cursor, writer: owner } = expected;
  const pending = pendingOpening(expected, fence);
  const valid =
    validStart(coverage.firstBucket, first, cursor) &&
    cursorMatches(expected, fence, pending) &&
    owner.poolHash ===
      createHash("sha256").update(coverage.pool).digest("hex") &&
    owner.generation === cursor.generation &&
    completeRestart(expected) &&
    canonical(expected) === canonical(actual) &&
    reconciled(expected, telemetry, first) &&
    orderedRanges(expected.ranges) &&
    validRanges(expected, fence, coverage.intervalDays, pending) &&
    expected.losses.every(
      (row) => row.bucket >= now - coverage.intervalDays * day
    );
  if (!valid) {
    return "invalid";
  }
  return pending ? "pending" : "closed";
};
