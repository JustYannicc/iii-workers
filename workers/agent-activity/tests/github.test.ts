import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { list } from "../src/contracts.ts";
import { listLive } from "../src/list.ts";
import { settings } from "../src/settings.ts";
import { Unwritten } from "../src/turns.ts";
import { at, content, from, iso, merged, pull, read, to } from "./stand-ins.ts";
import type { Fixtures } from "./stand-ins.ts";

const check = {
  bucket: "pending",
  startedAt: iso(at(60)),
  completedAt: null,
  link: content,
};
const failed = {
  bucket: "fail",
  startedAt: iso(at(50)),
  completedAt: iso(at(80)),
  description: content,
};
const github = async (overrides: Fixtures = {}) => {
  const { items, coverage, calls } = await read(
    {
      "session::list": () => ({ sessions: [] }),
      "github::pr::list": () => ({ value: [pull, merged] }),
      "github::pr::checks": () => ({ value: [check, failed] }),
      ...overrides,
    },
    true
  );
  const { status, reason } =
    coverage.find((row) => row.source === "github") ?? {};
  return { items, calls, coverage: `${status}/${reason}` };
};

test("a configured agent's pull requests: opened, merged and their checks", async () => {
  const { items, coverage } = await github();
  assert.deepEqual(
    items.map((item) => [item.kind, item.at, item.outcome, item.waiting_on]),
    [
      ["opened", iso(at(50)), "opened", undefined],
      ["checks", iso(at(60)), "waiting", "checks"],
      ["merged", iso(at(70)), "merged", undefined],
      ["checks", iso(at(80)), "failed", undefined],
    ]
  );
  assert.deepEqual(items[2]?.evidence, {
    function_id: "github::pr::view",
    author: "bot",
    url: "https://github.com/sample/project/pull/2",
  });
  assert.equal(coverage, "partial/search_limited");
});

test("GitHub is not asked until an agent is configured", async () => {
  const { coverage, calls } = await read();
  assert.deepEqual(
    coverage.find((row) => row.source === "github"),
    { source: "github", status: "unknown", reason: "not_configured" }
  );
  assert.ok(!calls.some((id) => id.startsWith("github::")));
});

test("other authors and times outside the window are left out", async () => {
  const { items, calls } = await github({
    "github::pr::list": () => ({
      value: [{ ...pull, author: { login: "another" } }, merged],
    }),
    "github::pr::view": () => ({ value: { ...merged, mergedAt: iso(to) } }),
  });
  assert.deepEqual(items, []);
  assert.ok(!calls.includes("github::pr::checks"));
});

test.each(["github::pr::checks", "github::pr::view"])(
  "an opening stays when %s fails",
  async (id) => {
    const { items, coverage } = await github({ [id]: () => {} });
    assert.equal(coverage, "partial/missing_details");
    assert.ok(items.some((row) => row.kind === "opened"));
  }
);

test("a failed search is unknown and a full page is cut", async () => {
  const away = await github({ "github::pr::list": () => {} });
  assert.equal(away.coverage, "unknown/unavailable");
  const full = await github({
    "github::pr::list": () => ({
      value: Array.from({ length: 10 }, (_, i) => ({ ...pull, number: i + 1 })),
    }),
  });
  assert.equal(full.coverage, "partial/page_limit");
});

test("a check without its time is missing, not made up", async () => {
  const { items, coverage } = await github({
    "github::pr::checks": () => ({ value: [{ ...check, startedAt: null }] }),
  });
  assert.equal(coverage, "partial/missing_details");
  assert.ok(!items.some((item) => item.kind === "checks"));
});

test("simultaneous checks count per pull, bucket and time, a hundred at most", async () => {
  const same = await github({
    "github::pr::checks": () => ({
      value: [check, check, { ...check, startedAt: iso(at(61)) }],
    }),
  });
  assert.deepEqual(
    same.items
      .filter((item) => item.kind === "checks")
      .map((item) => item.check_count),
    [2, 1]
  );
  const many = await github({
    "github::pr::checks": () => ({
      value: Array.from({ length: 1002 }, (_, i) => ({
        ...check,
        startedAt: iso(from + i),
      })),
    }),
  });
  assert.equal(many.coverage, "partial/row_limit");
  assert.equal(many.items.filter((item) => item.kind === "checks").length, 100);
});

test("a cold worker refuses before asking any source", async () => {
  const calls: string[] = [];
  const worker = serve(listLive).pipe(
    Layer.provide(Layer.mergeAll(settings.layer, Unwritten.layer)),
    Layer.provideMerge(
      testLayer({
        name: "agent-activity",
        intercept: ({ functionId }, proceed) => {
          calls.push(functionId);
          if (functionId === "configuration::ensure") {
            return Effect.succeed({ action: "preserved" });
          }
          return functionId === "configuration::get" ? Effect.never : proceed;
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(call(list, { from: iso(from), to: iso(to) })).pipe(
      Effect.provide(worker)
    )
  );
  assert.ok(
    calls.every((id) => id === list.id || id.startsWith("configuration::"))
  );
  assert.equal(result._tag, "Failure");
  assert.equal(result.failure._tag, "SettingsNotReady");
});
