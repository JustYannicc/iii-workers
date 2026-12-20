import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { call, implement, serve } from "iii-effect";
import { egressStatus } from "iii-effect-adapters/egress-contracts";
import { test } from "vitest";

import {
  check,
  continueSignIn,
  listAccounts,
  register,
  signIn,
} from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, until } from "./harness.ts";
import { describeStandIn } from "./stand-in/site.ts";

const who = { site: "stand-in", account: "personal" };
const site = describeStandIn("https://shop.example.com");
const signedIn = '<main data-user="personal">Account</main>';
const connected = until(
  "the sign-in to finish",
  call(listAccounts, {}),
  (out) => out.accounts[0]?.state === "connected"
);
const answer = async () => await Promise.resolve(new Response(signedIn));

test("a late first tab cannot take Continue from the newer sign-in", async () => {
  const opening = Deferred.makeUnsafe<true>();
  const release = Deferred.makeUnsafe<true>();
  const waiting = Promise.withResolvers<true>();
  const lateWaiting = Promise.withResolvers<true>();
  const finish = Promise.withResolvers<boolean>();
  const browser = fakeBrowser({
    beforeOpen: () =>
      Effect.gen(function* firstOpen() {
        if (yield* Deferred.succeed(opening, true)) {
          yield* Deferred.await(release);
        }
      }),
    send: answer,
  });
  browser.person = async () => {
    if (browser.opened.count > 1) {
      lateWaiting.resolve(true);
    }
    waiting.resolve(true);
    return await finish.promise;
  };
  const h = harness({ browser });
  const result = await h.run(
    Effect.gen(function* reopen() {
      yield* call(register, site);
      const old = yield* Effect.forkChild(Effect.result(call(signIn, who)));
      yield* Deferred.await(opening);
      const newer = yield* call(signIn, who);
      yield* Effect.promise(async () => await waiting.promise);
      yield* Deferred.succeed(release, true);
      const late = yield* Fiber.join(old);
      if (late._tag === "Success") {
        yield* Effect.promise(async () => await lateWaiting.promise);
      }
      const pressed = yield* call(continueSignIn, who);
      yield* connected;
      yield* until(
        "the confirmed tab to close",
        Effect.sync(() => browser.opened.open),
        (open) => open < (late._tag === "Failure" ? 1 : 2)
      );
      const stillOpen = browser.tabs.has(newer.tab ?? "");
      finish.resolve(false);
      yield* until(
        "both tabs to close",
        Effect.sync(() => browser.opened.open),
        (open) => open === 0
      );
      return { late, pressed, stillOpen, after: yield* call(listAccounts, {}) };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.pressed.continued, true);
  assert.equal(result.success.stillOpen, false);
  assert.equal(result.success.late._tag, "Failure");
  assert.equal(result.success.after.accounts[0]?.state, "connected");
});

test("a late route refusal cannot remove a newer completed sign-in", async () => {
  const atGate = Deferred.makeUnsafe<true>();
  const refused = Deferred.makeUnsafe<true>();
  const browser = fakeBrowser({ send: answer });
  browser.person = async () => await Promise.resolve(true);
  let first = true;
  const h = harness({
    browser,
    functions: serve(
      implement(egressStatus, () =>
        Effect.gen(function* down() {
          yield* Deferred.succeed(atGate, true);
          yield* Deferred.await(refused);
          return { up: false, reason: "offline" };
        })
      )
    ),
    onCall: ({ functionId, payload }) => {
      if (
        first &&
        functionId === "state::compare-and-set" &&
        JSON.stringify(payload).includes('"state":"signing_in"')
      ) {
        first = false;
        h.change({
          routes: { "stand-in": { egress: "home", runs_on: "engine" } },
        });
      }
    },
  });
  const result = await h.run(
    Effect.gen(function* refusedStart() {
      yield* call(register, site);
      const older = yield* Effect.forkChild(Effect.result(call(signIn, who)));
      yield* Deferred.await(atGate);
      h.change({ routes: {} });
      yield* call(signIn, who);
      const before = yield* connected;
      yield* Deferred.succeed(refused, true);
      const old = yield* Fiber.join(older);
      return { old, before, after: yield* call(listAccounts, {}) };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(result.success.old._tag === "Failure");
  assert.equal(result.success.old.failure._tag, "RouteUnavailable");
  assert.deepEqual(result.success.after, result.success.before);
  assert.equal(h.kept.size, 1);
});

test("checking a first sign-in leaves it waiting for its person", async () => {
  const finish = Promise.withResolvers<boolean>();
  const browser = fakeBrowser({ send: answer });
  browser.person = async () => await finish.promise;
  const result = await harness({ browser }).run(
    Effect.gen(function* whileWaiting() {
      yield* call(register, site);
      yield* call(signIn, who);
      const checked = yield* call(check, who);
      const during = yield* call(listAccounts, {});
      finish.resolve(true);
      const after = yield* until(
        "a terminal account state",
        call(listAccounts, {}),
        (out) => out.accounts[0]?.state !== "signing_in"
      );
      return { checked, during, after };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.checked, { ...who, state: "signing_in" });
  assert.deepEqual(result.success.during.accounts, [result.success.checked]);
  assert.equal(result.success.after.accounts[0]?.state, "connected");
});

test("a refused replacement does not restore a retired wait", async () => {
  const browser = fakeBrowser({ send: answer });
  const waiting = Promise.withResolvers<true>();
  const finish = Promise.withResolvers<boolean>();
  browser.person = async () => {
    waiting.resolve(true);
    return await finish.promise;
  };
  let replace = false;
  const h = harness({
    browser,
    onCall: ({ functionId, payload }) => {
      if (
        replace &&
        functionId === "state::compare-and-set" &&
        JSON.stringify(payload).includes('"state":"signing_in"')
      ) {
        replace = false;
        h.change({
          routes: { "stand-in": { egress: "home", runs_on: "engine" } },
        });
      }
    },
  });
  const result = await h.run(
    Effect.gen(function* refuse() {
      yield* call(register, site);
      yield* call(signIn, who);
      yield* Effect.promise(async () => await waiting.promise);
      replace = true;
      const attempt = yield* Effect.result(call(signIn, who));
      const after = yield* call(listAccounts, {});
      finish.resolve(true);
      yield* until(
        "the replaced tab to close",
        Effect.sync(() => browser.opened.open),
        (open) => open === 0
      );
      return { attempt, after, final: yield* call(listAccounts, {}) };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(result.success.attempt._tag === "Failure");
  assert.equal(result.success.attempt.failure._tag, "RouteUnavailable");
  assert.equal(result.success.after.accounts[0]?.why, "sign_in_unavailable");
  assert.deepEqual(result.success.final, result.success.after);
  assert.equal(h.kept.size, 0);
});

test("a check recovers an unfinished sign-in from an earlier worker", async () => {
  const h = harness({ browser: fakeBrowser({ send: answer }) });
  const result = await h.run(
    Effect.gen(function* restart() {
      yield* call(register, site);
      yield* saveAccount({ ...who, state: "signing_in", attempt: "previous" });
      return yield* call(check, who);
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.state, "needs_person");
  assert.equal(result.success.why, "never_signed_in");
  assert.equal(h.browser.opened.count, 0);
});

test("Continue cannot reach a retired tab while its replacement opens", async () => {
  const opening = Deferred.makeUnsafe<true>();
  const release = Deferred.makeUnsafe<true>();
  const waiting = Promise.withResolvers<true>();
  const finish = Promise.withResolvers<boolean>();
  const browser = fakeBrowser({
    beforeOpen: (number) =>
      number === 2
        ? Deferred.succeed(opening, true).pipe(
            Effect.andThen(Deferred.await(release))
          )
        : Effect.void,
    send: answer,
  });
  browser.person = async () => {
    waiting.resolve(true);
    return await finish.promise;
  };
  const result = await harness({ browser }).run(
    Effect.gen(function* replace() {
      yield* call(register, site);
      yield* call(signIn, who);
      yield* Effect.promise(async () => await waiting.promise);
      const next = yield* Effect.forkChild(call(signIn, who));
      yield* Deferred.await(opening);
      const pressed = yield* call(continueSignIn, who);
      yield* Deferred.succeed(release, true);
      yield* Fiber.join(next);
      finish.resolve(true);
      yield* connected;
      yield* until(
        "both tabs to close",
        Effect.sync(() => browser.opened.open),
        (open) => open === 0
      );
      return pressed;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.continued, false);
});
