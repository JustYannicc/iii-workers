// What a real Codex pool can lack for a minute.
import assert from "node:assert/strict";

import { test } from "vitest";

import { bridgeReadings } from "../src/bridged-readings.ts";
import { openCapture, recapture } from "../src/capture-format.ts";
import { packCapture } from "../src/capture-layout.ts";
import { limit, session, week } from "../src/claude-inventory.ts";
import { gaugeView, observation } from "../src/gauge-projection.ts";
import { gaugePlan, reuseGauges } from "../src/gauge-reuse.ts";
import { trackHolds } from "../src/held-accounts.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import type { Reading } from "../src/readings.ts";
import { bookedPool } from "./booked-pools.ts";
import { minute, route, sample, start } from "./claude-data.ts";
import { codex, dialOf, framesOf, people, pool } from "./codex-pools.ts";
import { evidenceFor } from "./session-pools.ts";

// Each second is one place where a period can end between an answer and its
// capture, also when the calendar week opens or closes.
test.each([0, 1, 2, 12, 23, 34, 45, 56])(
  "a pool whose periods end at second %i of a minute keeps its figures",
  (second) => {
    const history = bookedPool({
      ...pool,
      sessionEnds: second * 1000,
      // The recorder starts with the second capture before the first week.
      weekEnds: (second > 1 ? -minute : 0) + second * 1000,
    });
    const spare = dialOf(history);
    // The same work leaves the same, but for what is estimated at an end.
    assert.ok(spare >= 70 && spare <= 72, `${spare}`);
  }
);

const holdFirst = (row: Reading): Reading => {
  const first = row.routes[0]?.account;
  return recapture(
    row,
    row.routes.map((r) => (r.account === first ? { ...r, healthy: false } : r)),
    new Map()
  );
};

test("an account that waits after a refusal costs no figures", () => {
  const history = bookedPool({ ...pool, accounts: 3 });
  const held = history.map((row, i) =>
    i % 3000 === 1500 ? holdFirst(row) : row
  );
  assert.equal(dialOf(held), dialOf(history));
});

// Whether waiting this long, in minutes, is too long for the plan.
const tooLong = (
  left: number,
  waits: (i: number) => boolean,
  count: number
) => {
  const history = Array.from({ length: count + 1 }, (_, i) => {
    const at = start + i * minute;
    const own = codex(
      at,
      "a",
      [limit - left, 1000],
      [start + session, start + week]
    );
    // The last reading has to be a usual one.
    return sample(at, [{ ...own, healthy: i === count || !waits(i) }]);
  });
  const judge = trackHolds();
  return framesOf(history).map(judge).includes(true);
};

test("a wait with an empty limit is usual, however long", () => {
  assert.equal(
    tooLong(0, () => true, 299),
    false
  );
  assert.equal(
    tooLong(99, () => true, 299),
    false
  );
});

test("a wait with room in every limit counts for ten minutes and an hour a day", () => {
  assert.equal(
    tooLong(5000, (i) => i < 10, 60),
    false
  );
  assert.equal(
    tooLong(5000, (i) => i < 11, 60),
    true
  );
  assert.equal(
    tooLong(5000, (i) => i % 20 < 4, 299),
    false
  );
  assert.equal(
    tooLong(5000, (i) => i % 20 < 5, 299),
    true
  );
});

test("a third missing minute is never filled, even when a limit just ended", () => {
  const ends = start + 3 * minute - 10_000;
  const rows = [0, 1, 2, 3].map((i) => {
    const at = start + i * minute;
    const own = codex(at - 20_000, "a", [5000, 1000], [ends, start + week]);
    return sample(at, [
      i === 0
        ? own
        : {
            ...own,
            healthy: false,
            unavailable: true as const,
            windows: [],
          },
    ]);
  });
  assert.deepEqual(
    bridgeReadings(rows, ["codex"]).map((r) => r.routes[0]?.windows.length),
    [2, 2, 0, 0]
  );
});

test("without an answer a second missing minute stays missing", () => {
  const first = start + minute - 20_000;
  const second = start + 2 * minute - 20_000;
  const rows = [0, 1, 2].map((i) => {
    const at = start + i * minute;
    const own = codex(at, "a", [5000, 1000], [first, second]);
    return sample(at, [
      i === 0
        ? own
        : {
            ...own,
            connected: false,
            healthy: false,
            unavailable: true as const,
            windows: [],
          },
    ]);
  });
  assert.deepEqual(
    bridgeReadings(rows, ["codex"]).map((r) => r.routes[0]?.windows.length),
    [2, 2, 0]
  );
});

// Two minutes in a row without a balance. The second one's answer comes this long
// after the date of the five hours.
const filledPast = (late: number, provider = "codex") => {
  const answered = start + 2 * minute - 30_000;
  const ends = [answered - late, start + week] as const;
  const rows = [0, 1, 2].map((i) => {
    const at = start + i * minute;
    const own = {
      ...codex(at - 30_000, "a", [5000, 1000], ends),
      provider,
    };
    return sample(at, [
      i === 0
        ? own
        : { ...own, healthy: false, unavailable: true as const, windows: [] },
    ]);
  });
  return bridgeReadings(rows, [provider]).map(
    (r) => r.routes[0]?.windows.length
  );
};

test("a date up to five seconds before the answer explains a second missing minute", () => {
  assert.deepEqual(filledPast(5000), [2, 2, 2]);
  assert.deepEqual(filledPast(6000), [2, 2, 0]);
});

test("a failed read without a date nearby stays missing in the second minute", () => {
  // The five hours end an hour later.
  assert.deepEqual(filledPast(-60 * minute), [2, 2, 0]);
});

test("Claude's second missing minute still takes a date after its answer", () => {
  assert.deepEqual(filledPast(-1000, "claude"), [2, 2, 2]);
  assert.deepEqual(filledPast(1000, "claude"), [2, 2, 0]);
});

// A failed capture as it is stored now, packed, and as older ones were.
const failedAt = (at: number, packed: boolean): Reading =>
  packed
    ? openCapture(
        packCapture({ at, regular: true, routes: [], unavailable: true }),
        []
      )
    : { at, regular: true, routes: [], unavailable: true };

test.each([true, false])(
  "a failed capture before the plan keeps the dial's reuse (packed: %s)",
  (packed) => {
    const history = bookedPool({ ...pool, weeks: 3 });
    // The next minute lacks an account, so only the plan's own rows match.
    const at = history.findIndex(
      (row, i) =>
        row.at > start + 2 * week + 60 * minute &&
        row.routes.some((r) => r.windows.length === 0) &&
        history[i - 1]?.routes.every((r) => r.windows.length > 0) === true
    );
    const known = history.slice(0, at);
    const evidence = evidenceFor(
      known,
      people,
      "codex",
      known[0]?.routes[0]?.account
    );
    const { policy, roster } = evidence;
    const context = (now: number) => ({
      now,
      policy,
      roster: { ...roster, cutoff: null },
    });
    const plan = gaugePlan(
      gaugeView(prepareCapacity(evidence, [], true)),
      context(evidence.now),
      known.at(-1)
    );
    const [before, last, next] = history.slice(at - 2, at + 1);
    assert.ok(before && last && next);
    const again = reuseGauges(plan, context(next.at), [
      failedAt(before.at, packed),
      last,
      next,
    ]);
    assert.equal(again?.projectedAt, evidence.now);
  }
);

test("a long wait with room left leaves the plan without figures", () => {
  const history = bookedPool(pool);
  const waitsFor = (count: number) =>
    history.map((row, i) =>
      i >= 5000 && i < 5000 + count ? holdFirst(row) : row
    );
  const figureOf = (rows: readonly Reading[]) => {
    const account = history[0]?.routes[0]?.account;
    const evidence = evidenceFor(rows, people, "codex", account);
    const { request, verify } = prepareCapacity(evidence, [], false, true);
    const [stage] = projectCapacity(request, verify, "exhausted").stages;
    return stage?.providers[0]?.minimumAccounts;
  };
  assert.equal(figureOf(waitsFor(9)), figureOf(history));
  assert.ok((figureOf(history) ?? 0) > 0);
  assert.equal(figureOf(waitsFor(12)), undefined);
});

test("an account that waits right now is the reason for no count", () => {
  const history = bookedPool(pool);
  const last = history.at(-1);
  assert.ok(last);
  const evidence = evidenceFor(
    [...history.slice(0, -1), holdFirst(last)],
    people,
    "codex",
    last.routes[1]?.account
  );
  const { request, verify } = prepareCapacity(evidence, [], false, true);
  const [stage] = projectCapacity(request, verify, "exhausted").stages;
  assert.equal(
    stage?.providers[0]?.reason,
    "Restore disconnected accounts before sizing more capacity"
  );
});

test("a dial lasts until the next capture is due, and no longer", () => {
  for (const provider of ["claude", "codex"]) {
    const at = start + minute;
    const own = codex(at - 71_000, "a", [0, 1000], [null, start + week]);
    const row = sample(at, [
      provider === "codex"
        ? own
        : { ...route(at - 71_000, [0, 1000], "a", "one") },
    ]);
    const shown = (now: number) =>
      "expiresAt" in observation({ inventoryNow: row, now }, provider);
    assert.equal(shown(at + 60_000), true);
    assert.equal(shown(at + 85_999), true);
    assert.equal(shown(at + 86_000), false);
  }
});
