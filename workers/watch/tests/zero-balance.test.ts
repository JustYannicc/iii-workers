import assert from "node:assert/strict";

import { test } from "vitest";

import { pageStatus } from "../src/page-status.ts";
import { forecast } from "../src/runway.ts";
import { minute, route, start } from "./claude-data.ts";
import type { Route } from "./claude-data.ts";

const week = (decreasing = false) =>
  Array.from({ length: 61 }, (_, i) => {
    const at = start + i * minute;
    return {
      at,
      regular: true,
      routes: [
        route(
          at,
          [1000, decreasing ? 9940 + i : 10_000],
          "a",
          "claude-opus-4-6"
        ),
      ],
    };
  });

test("a fresh empty week is exhausted before and after learning, even with flat demand", () => {
  const history = week();
  const now = start + 60 * minute;
  assert.equal(
    forecast("claude", history.slice(0, 1), start).state,
    "exhausted"
  );
  const row = forecast("claude", history, now);
  assert.equal(row.state, "exhausted");
  assert.equal(row.exhaustionAt, now);
  assert.equal(forecast("claude", history, now + 2 * minute).state, "stale");
  assert.equal(forecast("claude", week(true), now).state, "exhausted");
  const [view] = pageStatus({ history, now, incidents: [] }).providers;
  assert.equal(view?.healthy, 1);
  assert.equal(view?.level, "exhausted");
});

test("a week that stays empty after earlier use is exhausted before a forecast exists", () => {
  const history = week().slice(0, 31);
  const [first] = history;
  assert.ok(first);
  first.routes = [route(start, [1000, 9999], "a", "claude-opus-4-6")];
  assert.equal(
    forecast("claude", history, start + 30 * minute).state,
    "exhausted"
  );
});

const decliningBeforeRefill = (now: number) =>
  week(true).map((row) => ({
    ...row,
    routes: row.routes.map((r) => ({
      ...r,
      windows: r.windows.map((w) =>
        w.claudeWindow === "seven_day" ? { ...w, resetAt: now + 30_000 } : w
      ),
    })),
  }));

test("a measured decline keeps its forecast when the next minute includes a refill", () => {
  const now = start + 60 * minute;
  const history = decliningBeforeRefill(now);
  assert.equal(forecast("claude", history, now).state, "healthy");
  assert.equal(
    forecast("claude", history.slice(0, 20), start + 19 * minute).state,
    "learning"
  );
});

test.each([
  { maxStreams: 1, reserved: 99 },
  { maxStreams: 1, reserved: 100 },
  { maxStreams: 2, reserved: 99 },
  { maxStreams: 2, reserved: 100 },
])(
  "a peer reserving $reserved units with one of $maxStreams streams occupied cannot change a measured refill",
  ({ maxStreams, reserved }) => {
    const now = start + 60 * minute;
    const history = decliningBeforeRefill(now).map(({ at, routes }) => {
      const peer = route(at, [9900, 1000], "b", "claude-sonnet-4-6");
      const other = {
        ...peer,
        streams: 1,
        maxStreams,
        windows: peer.windows.map((w) => ({ ...w, reserved })),
      };
      return { at, regular: true, routes: [...routes, other] };
    });
    const result = forecast("claude", history, now);
    assert.equal(result.state, "healthy");
    assert.equal(result.exhaustionAt, null);
  }
);

test("a live peer or a valid family alternative prevents an all-empty verdict", () => {
  const empty = route(start, [1000, 10_000]);
  const peer = route(start, [1000, 1000], "b");
  const family = route(start, [1000, 1000, 10_000], "a", "claude-sonnet-4-6");
  for (const routes of [[empty, peer], [family]]) {
    assert.equal(
      forecast("claude", [{ at: start, routes }], start).state,
      "learning"
    );
  }
  assert.equal(
    forecast(
      "claude",
      [{ at: start, routes: [empty, { ...peer, unavailable: true }] }],
      start
    ).state,
    "stale"
  );
  assert.equal(
    forecast(
      "claude",
      [
        {
          at: start,
          routes: [{ ...empty, hold: { kind: "admin_disconnected" } }],
        },
      ],
      start
    ).state,
    "disconnected"
  );
});

const reservedSonnet = (
  at: number,
  reserved: number,
  opusUsed = 10_000
): Route => {
  const r = route(at, [9900, 1000, opusUsed], "a", "claude-sonnet-4-6");
  return {
    ...r,
    windows: r.windows.map((w) =>
      w.claudeWindow === "five_hour" ? { ...w, reserved } : w
    ),
  };
};

const sonnetHistory = (reserved: number) =>
  week().map(({ at, regular }) => ({
    at,
    regular,
    routes: [reservedSonnet(at, reserved)],
  }));

test("runway needs spendable quota for a family alternative while Health ignores reservations", () => {
  const held = sonnetHistory(100);
  const free = sonnetHistory(99);
  const now = start + 60 * minute;
  for (const rows of [held.slice(0, 1), held]) {
    const at = rows.at(-1)?.at ?? start;
    const result = forecast("claude", rows, at);
    assert.equal(result.state, "exhausted");
    assert.equal(result.exhaustionAt, at);
  }
  assert.equal(forecast("claude", free.slice(0, 1), start).state, "learning");
  assert.equal(forecast("claude", free, now).state, "healthy");
  const level = (rows: typeof held) =>
    pageStatus({ history: rows, now, incidents: [] }).providers[0]?.level;
  assert.equal(level(held), "limited");
  assert.equal(level(free), level(held));
});

const initialState = (routes: readonly Route[]) =>
  forecast("claude", [{ at: start, routes }], start).state;

test("a verified zero still counts while its account is busy or cooling down", () => {
  const peer = {
    ...reservedSonnet(start, 100, 1000),
    streams: 1,
    maxStreams: 2,
  };
  const empty = route(start, [1000, 10_000], "b", "claude-sonnet-4-6");
  const busy = { ...empty, streams: empty.maxStreams };
  assert.equal(initialState([peer, busy]), "exhausted");
  assert.equal(initialState([{ ...empty, healthy: false }, peer]), "exhausted");
  assert.equal(
    initialState([reservedSonnet(start, 99, 1000), busy]),
    "learning"
  );
  assert.equal(initialState([peer, { ...busy, connected: false }]), "learning");
  assert.equal(
    initialState([
      peer,
      {
        ...busy,
        windows: busy.windows.map((w) => ({ ...w, limit: null })),
      },
    ]),
    "learning"
  );
});

test("a fully reserved peer cannot cover a zero but reservations alone do not establish one", () => {
  const peer = reservedSonnet(start, 100, 1000);
  const empty = route(start, [1000, 10_000], "b", "claude-sonnet-4-6");
  assert.equal(initialState([peer]), "learning");
  assert.equal(initialState([peer, empty]), "exhausted");
  assert.equal(
    initialState([reservedSonnet(start, 99, 1000), empty]),
    "learning"
  );
});

const codex = (account: string, remaining: number, group = "shared") => {
  const r = route(start, [1000, 10_000], account);
  return {
    ...r,
    provider: "codex",
    model: "test",
    windows: r.windows.map((w, i) => ({
      ...w,
      bucket: i === 0 ? `${group}-primary` : `${group}-secondary`,
      shared: true,
      remaining: i === 0 ? 9000 : remaining,
    })),
  };
};

const sharedState = (a: number, b: number) =>
  forecast(
    "codex",
    [{ at: start, routes: [codex("a", a), codex("b", b)] }],
    start
  ).state;
test("shared primary and weekly balances can prove exhaustion without demand attribution", () => {
  assert.equal(sharedState(0, 0), "exhausted");
  assert.equal(sharedState(0, 1000), "learning");
  assert.equal(sharedState(1000, 1000), "learning");
});

test("two independent shared groups can both have an empty week", () => {
  const routes = [codex("a", 0, "one"), codex("b", 0, "two")];
  assert.equal(
    forecast("codex", [{ at: start, routes }], start).state,
    "exhausted"
  );
  assert.equal(
    forecast(
      "codex",
      [{ at: start, routes: [...routes, codex("c", 1000, "three")] }],
      start
    ).state,
    "learning"
  );
});

/** Sonnet's account with requests running that hold what is left of one limit. */
const holding = (name: string, opusUsed: number, shared = false) => {
  const r = route(
    start,
    [1000, 1000, opusUsed, 1000, 1000, 1000, 1000],
    "a",
    "claude-sonnet-4-6"
  );
  return {
    ...r,
    windows: r.windows.map((w) => ({
      ...w,
      shared,
      ...(w.claudeWindow === name && { remaining: 100, reserved: 100 }),
    })),
  };
};

/** Opus's week is empty, so Sonnet is served as a last resort. */
const last = (name: string) => initialState([holding(name, 10_000)]);

test("requests running on a third family's week leave the alternative open", () => {
  assert.notEqual(last("seven_day_fable"), "exhausted");
  assert.equal(last("seven_day_sonnet"), "exhausted");
  assert.equal(last("seven_day_cowork"), "exhausted");
});

test("requests running on another family's week leave a peer open", () => {
  const empty = route(start, [1000, 10_000], "b", "claude-sonnet-4-6");
  const beside = (name: string, shared = false) =>
    initialState([holding(name, 1000, shared), empty]);
  assert.notEqual(beside("seven_day_fable"), "exhausted");
  assert.notEqual(beside("seven_day_opus"), "exhausted");
  assert.equal(beside("seven_day_sonnet"), "exhausted");
  assert.equal(beside("seven_day"), "exhausted");
  // Keys that share a subscription are held to every limit.
  assert.equal(beside("seven_day_fable", true), "exhausted");
});
