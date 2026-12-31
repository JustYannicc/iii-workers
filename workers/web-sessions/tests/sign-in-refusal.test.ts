// A sign-in whose start is refused, or that an earlier worker left unfinished, leaves the account
// in a state the next call can act on, never deleted by a write that may land late.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  changed,
  check,
  listAccounts,
  register,
  run,
  signIn,
} from "../src/contracts.ts";
import { newAttempt, saveAccount } from "../src/records.ts";
import { beginSignIn, putBack } from "../src/sign-in-attempt.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness } from "./harness.ts";
import { describeStandIn } from "./stand-in/site.ts";

const who = { site: "stand-in", account: "personal" };
const site = describeStandIn("https://shop.example.com");
const answer = async () =>
  await Promise.resolve(
    new Response('<main data-user="personal">Account</main>')
  );

test("a first sign-in the route refuses is marked, never deleted", async () => {
  const deletes: unknown[] = [];
  let refuse = true;
  const h = harness({
    browser: fakeBrowser({ send: answer }),
    onCall: ({ functionId, payload }) => {
      if (functionId === "state::delete") {
        deletes.push(payload);
      }
      if (
        refuse &&
        functionId === "state::compare-and-set" &&
        JSON.stringify(payload).includes('"state":"signing_in"')
      ) {
        refuse = false;
        h.change({
          routes: { "stand-in": { egress: "home", runs_on: "engine" } },
        });
      }
    },
  });
  const result = await h.run(
    Effect.gen(function* refused() {
      yield* call(register, site);
      const attempt = yield* Effect.result(call(signIn, who));
      return { attempt, after: yield* call(listAccounts, {}) };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(result.success.attempt._tag === "Failure");
  assert.equal(result.success.attempt.failure._tag, "RouteUnavailable");
  assert.equal(result.success.after.accounts[0]?.state, "needs_person");
  assert.equal(result.success.after.accounts[0]?.why, "sign_in_unavailable");
  assert.equal(
    deletes.filter((p) => JSON.stringify(p).includes("web-sessions.accounts"))
      .length,
    0
  );
});

test("a check recovers a sign-in an earlier worker left without an attempt", async () => {
  const h = harness({ browser: fakeBrowser({ send: answer }) });
  const result = await h.run(
    Effect.gen(function* legacy() {
      yield* call(register, site);
      yield* saveAccount({ ...who, state: "signing_in" });
      const blocked = yield* Effect.result(
        call(run, {
          ...who,
          intent: "read",
          steps: [{ do: "go" as const, path: "/cart" }],
        })
      );
      return { blocked, checked: yield* call(check, who) };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { blocked, checked } = result.success;
  assert.ok(blocked._tag === "Failure");
  assert.ok(blocked.failure._tag === "SiteUnavailable");
  assert.match(blocked.failure.reason, /starts again on Connections/u);
  assert.equal(checked.state, "needs_person");
  assert.equal(checked.why, "never_signed_in");
  assert.equal(h.browser.opened.count, 0);
});

test("restoring a refused reconnect announces the saved state even when its tab finished first", async () => {
  const changes: unknown[] = [];
  const h = harness({
    onCall: ({ functionId, payload }) => {
      if (functionId === changed.id) {
        changes.push(payload);
      }
    },
  });
  const saved = {
    ...who,
    state: "connected" as const,
    checked_at: "2026-01-01T00:00:00Z",
  };
  const result = await h.run(
    Effect.gen(function* refused() {
      yield* call(register, site);
      yield* saveAccount(saved);
      const { attempt, finished } = newAttempt();
      const { before, rec } = yield* beginSignIn(
        site,
        who.account,
        true,
        undefined,
        attempt
      );
      // The detached tab can finish while the refused start awaits the store.
      yield* finished;
      yield* putBack(rec, before, undefined);
      return yield* call(listAccounts, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.accounts, [saved]);
  assert.deepEqual(changes, [saved, { ...saved, state: "signing_in" }, saved]);
});
