import assert from "node:assert/strict";

import type { Route } from "pool-routing";
import { test } from "vitest";

import { leftOut, rememberLeftOut } from "../src/proxy/left-out.ts";
import { rememberUsagePages, usagePages } from "../src/proxy/usage-pages.ts";

const slots = [
  { account: "one", provider: "codex" },
  { account: "two-b", provider: "claude" },
  { account: "three", provider: "claude" },
];
const read = (raw: string | null) => {
  const routes: Route[] = [];
  rememberUsagePages(routes, raw, slots);
  return usagePages(routes);
};

test("a silent usage page is passed on by position, and whether it ever answered", () => {
  assert.deepEqual(
    read("v1;three=silent,1790000000000,counted;two-b=never,7"),
    [
      {
        answered: true,
        counted: true,
        position: 3,
        provider: "claude",
        since: 1_790_000_000_000,
      },
      {
        answered: false,
        counted: false,
        position: 2,
        provider: "claude",
        since: 7,
      },
    ]
  );
  assert.deepEqual(read("v1"), []);
});

test("anything else about the pages is no list at all", () => {
  for (const raw of [
    null,
    "",
    "v2",
    "v1;four=silent,7",
    "v1;three=silent",
    "v1;three=silent,0",
    "v1;three=silent,soon",
    "v1;three=quiet,7",
    "v1;three=silent,7,more",
    "v1;three=silent,7;three=silent,7",
  ]) {
    assert.equal(read(raw), undefined, String(raw));
  }
});

test("an account whose page and answers contradict each other keeps that reason", () => {
  const routes: Route[] = [];
  rememberLeftOut(routes, "v1;three=extra_usage_unclear", slots);
  assert.deepEqual(leftOut(routes)?.accounts, [
    { position: 3, provider: "claude", reason: "extra_usage_unclear" },
  ]);
});
