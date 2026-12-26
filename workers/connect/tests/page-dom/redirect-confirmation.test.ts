// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { afterEach, test } from "vitest";

import { reviewProvider } from "../../ui/src/provider-tab.ts";
import type { ProviderCheck } from "../../ui/src/provider-tab.ts";
import { rememberConfirmation } from "../../ui/src/redirect-confirmation.ts";
import type { ProviderReview } from "../../ui/src/suites.ts";

const review: ProviderReview = {
  account: "work",
  service: "gmail",
  services: ["Gmail"],
  address: "https://consent.example.com",
  callback: "https://auth.example.com/connect/callback",
  registration: { ref: "workref", id: "work-app" },
  client: "Office",
  moves: [],
  confirm: "reviewed",
};

const start = async (first = review, suite = "google") => {
  let asked = false;
  const provider: ProviderCheck = {
    suite,
    ask: () => assert.fail("The first sign-in already has its review"),
    confirm: async (words) => {
      const { confirmLabel } = words(false);
      assert.equal(confirmLabel, "This URI is allowed");
      asked = true;
      return await Promise.resolve(true);
    },
  };
  const answer = await reviewProvider(
    { input: { service: first.service }, first, kind: "sign-in" },
    provider,
    "console.example.com"
  );
  assert.equal(answer, first);
  return { asked, pending: provider.pending };
};

afterEach(() => {
  sessionStorage.clear();
});

test("only a completed attempt leaves a confirmation and the next attempt consumes it", async () => {
  const first = await start();
  assert.ok(first.asked);
  assert.ok(first.pending);
  assert.equal(sessionStorage.length, 0);
  rememberConfirmation(first.pending);
  assert.equal(sessionStorage.length, 1);
  const key = sessionStorage.key(0);
  assert.ok(key !== null);
  assert.match(key, /^iii\.oauth\.redirect\.[a-f0-9]{64}$/u);
  assert.match(sessionStorage.getItem(key) ?? "", /^[a-f0-9]{64}$/u);
  const next = await start();
  assert.equal(next.asked, false);
  assert.equal(sessionStorage.length, 0);
  const retry = await start();
  assert.ok(retry.asked);
});

test.each([
  { suite: "other", first: review },
  {
    suite: "google",
    first: { ...review, address: "https://other.example.com" },
  },
  {
    suite: "google",
    first: { ...review, registration: { ref: "other", id: "work-app" } },
  },
  {
    suite: "google",
    first: { ...review, registration: { ref: "workref", id: "new-app" } },
  },
  {
    suite: "google",
    first: { ...review, callback: "https://new.example.com/connect/callback" },
  },
])(
  "a different suite, provider, reference, client ID or callback asks again (%#)",
  async ({ suite, first }) => {
    const { pending } = await start();
    assert.ok(pending);
    rememberConfirmation(pending);
    const next = await start(first, suite);
    assert.ok(next.asked);
  }
);

test("cleared or unreadable confirmations ask again", async () => {
  const { pending } = await start();
  assert.ok(pending);
  sessionStorage.setItem(pending.key, "unrecognized");
  const unreadable = await start();
  assert.ok(unreadable.asked);
  rememberConfirmation(pending);
  sessionStorage.clear();
  const cleared = await start();
  assert.ok(cleared.asked);
});
