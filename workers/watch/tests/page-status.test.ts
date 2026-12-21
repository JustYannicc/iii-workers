import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { pageStatus } from "../src/page-status.ts";
import { StatusView } from "../src/report.ts";
import {
  now,
  direct,
  quarter,
  MINUTE,
  history,
  synthetic,
  route,
  resetAt,
} from "./status-data.ts";

test("arbitrary saturation and 429 holds cannot change any minute of a one-account view", () => {
  const idle = history.map((row) => ({
    ...row,
    routes: [route("alpha", "slot", row.at, 0)],
  }));
  const busy = idle.map((row, i) => ({
    ...row,
    routes: row.routes.map((r) => ({
      ...r,
      healthy: i % 3 !== 0,
      streams: i % 5 === 0 ? r.maxStreams : 0,
      windows: r.windows.map((w) => ({ ...w, reserved: i % 7 })),
    })),
  }));
  for (const [i, row] of idle.entries()) {
    const input = { now: row.at, history: idle.slice(0, i + 1), incidents: [] };
    const expected = pageStatus(input);
    // The full window starts at the first close, so minute 15 confirms it.
    assert.equal(expected.providers[0]?.level, i < 15 ? "unknown" : "ok");
    assert.equal(
      JSON.stringify(pageStatus({ ...input, history: busy.slice(0, i + 1) })),
      JSON.stringify(expected)
    );
  }
});

test("the schema refuses incident times and draw-sensitive incident kinds", () => {
  const view = pageStatus(synthetic);
  const [incident] = view.incidents;
  assert.ok(incident);
  for (const change of [
    { openedAt: now },
    { updatedAt: now },
    { kind: "capacity" },
  ]) {
    assert.throws(() =>
      Schema.encodeUnknownSync(StatusView)({
        ...view,
        incidents: [{ ...incident, ...change }],
      })
    );
  }
});

test("an interior minute's draw cannot change any byte of the team view", () => {
  const changed = history.map((row) =>
    row.at === now - 10 * MINUTE
      ? {
          ...row,
          routes: row.routes.map((r) => ({
            ...r,
            windows: r.windows.map((w) => ({ ...w, remaining: 0 })),
          })),
        }
      : row
  );
  assert.equal(
    JSON.stringify(pageStatus({ ...synthetic, history: changed })),
    JSON.stringify(pageStatus(synthetic))
  );
});

test("providers with only fixed windows never publish a reset", () => {
  const shifted = history.map((row) => ({
    ...row,
    routes: row.routes.map((r) => ({
      ...r,
      windows: r.windows.map((w) => ({
        ...w,
        resetAt: resetAt + 7 * MINUTE + 123,
      })),
    })),
  }));
  const result = pageStatus({ ...synthetic, history: shifted });
  assert.deepEqual(
    result.providers.map((p) => p.nextResetAt),
    [null, null, null]
  );
});

test("all four exact fields stay null across histories, resets, draws and incidents", () => {
  const levels = new Set<string>();
  for (const rows of [[], history.slice(-1), history.slice(-20), history]) {
    for (const remaining of [0, 300, 604]) {
      for (const reset of [null, now, resetAt, resetAt + quarter]) {
        const samples = rows.map((row) => ({
          ...row,
          routes: row.routes.map((r) => ({
            ...r,
            windows: r.windows.map((w) => ({
              ...w,
              remaining,
              resetAt: reset,
            })),
          })),
        }));
        for (const incidents of [
          [],
          synthetic.incidents,
          ...synthetic.incidents.map((incident) => [incident]),
        ]) {
          for (const clock of [
            now - MINUTE,
            now,
            synthetic.now,
            now + quarter,
            resetAt,
            resetAt + MINUTE,
          ]) {
            const view = pageStatus({
              now: clock,
              history: samples,
              incidents,
            });
            const fresh = rows.some(
              (row) => row.at <= clock && clock - row.at < 2 * MINUTE
            );
            assert.equal(view.providers.length, fresh ? 3 : 0);
            assert.deepEqual(
              view.incidents.map((r) => r.kind),
              incidents
                .map((r) => r.kind)
                .filter((kind) => direct.includes(kind))
                .toSorted()
            );
            for (const provider of view.providers) {
              levels.add(provider.level);
              assert.deepEqual(
                [
                  provider.deficit,
                  provider.exhaustionAt,
                  provider.unit,
                  provider.exactAt,
                ],
                [null, null, null, null]
              );
            }
          }
        }
      }
    }
  }
  assert.deepEqual([...levels].toSorted(), [
    "exhausted",
    "ok",
    "tight",
    "unknown",
  ]);
});

test("the wire schema refuses even a single exact figure", () => {
  const view = pageStatus(synthetic);
  const [provider] = view.providers;
  assert.ok(provider);
  for (const change of [
    { deficit: 0 },
    { exhaustionAt: now },
    { unit: "tokens" },
    { exactAt: now },
  ]) {
    assert.throws(() =>
      Schema.encodeUnknownSync(StatusView)({
        ...view,
        providers: [{ ...provider, ...change }],
      })
    );
  }
});

test("paid counts the inventory and healthy counts connected available accounts once", () => {
  const slot = route("alpha", "first", now, 604);
  const routes = [
    { ...slot, healthy: false, streams: slot.maxStreams },
    { ...slot, model: "another", healthy: false, windows: [] },
    { ...slot, account: "second", connected: false },
    { ...slot, account: "third", unavailable: true },
    { ...slot, account: "fourth", windows: [] },
  ];
  const input = {
    now,
    incidents: [],
    history: [{ at: now, regular: true, routes }],
  };
  const [view] = pageStatus(input).providers;
  assert.equal(view?.paid, 4);
  assert.equal(view?.healthy, 2);
});

test("a failed capture uses the last fresh inventory, then gives the no-data view", () => {
  const last = now - 45_000;
  const successful = [last - quarter, last].map((at) => ({
    at,
    regular: true,
    routes: [route("alpha", "slot", at, 604)],
  }));
  const failure = {
    at: last + MINUTE,
    regular: true,
    unavailable: true,
    routes: [],
  };
  const input = {
    now: failure.at + 5000,
    history: [...successful, failure],
    incidents: synthetic.incidents,
  };
  const fallback = pageStatus(input);
  assert.deepEqual(fallback, pageStatus({ ...input, history: successful }));
  assert.equal(fallback.asOf, now - quarter);
  assert.equal(fallback.providers[0]?.level, "exhausted");
  assert.equal(fallback.providers[0]?.healthy, 1);
  const stale = { ...input, now: last + 2 * MINUTE };
  assert.deepEqual(pageStatus(stale), pageStatus({ ...stale, history: [] }));
  assert.deepEqual(
    pageStatus({ ...input, history: [failure] }),
    pageStatus({ ...input, history: [] })
  );
});
