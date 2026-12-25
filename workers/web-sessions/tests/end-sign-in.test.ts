// A manager ends one open sign-in for its person: the tab closes, the account is what it was, and
// the ended sign-in neither counts as failed nor saves anything later.
import assert from "node:assert/strict";

import { Deferred, Effect, Fiber, Option } from "effect";
import { call } from "iii-effect";
import { afterAll, test } from "vitest";

import {
  endSignIn,
  listAccounts,
  register,
  signIn,
  signOut,
} from "../src/contracts.ts";
import { loginAllowed } from "../src/logins.ts";
import { saveAccount } from "../src/records.ts";
import type { Account } from "../src/records.ts";
import { FIX } from "../src/session.ts";
import {
  endWait,
  retireWait,
  waitOnce,
  waitsForPerson,
} from "../src/sign-in-ready.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, until } from "./harness.ts";
import { describeStandIn, startStandIn } from "./stand-in/site.ts";
import type { StandIn } from "./stand-in/site.ts";

const site: StandIn = await startStandIn();
afterAll(async () => {
  await site.close();
});

const who = { account: "personal", site: "stand-in" };
const described = describeStandIn(site.origin);
const at = "2026-01-01T00:00:00.000Z";
const signedOut: Account = {
  ...who,
  checked_at: at,
  fix: FIX.signed_out,
  state: "needs_person",
  why: "signed_out",
};

const login = {
  password: "secret://SHOP_PW",
  username: "secret://SHOP_USER",
};
const working: Account = { ...who, checked_at: at, state: "connected" };

const listed = call(listAccounts, { include_active: true }).pipe(
  Effect.map(({ accounts }) => accounts[0])
);

/** Tabs whose person does nothing until the test says that they are done. */
const waiting = (options: Parameters<typeof harness>[0] = {}) => {
  const h = harness(options);
  const done = Promise.withResolvers<boolean>();
  h.browser.person = async () => await done.promise;
  const closed = until(
    "every tab to close",
    Effect.sync(() => h.browser.opened.open),
    (open) => open === 0
  );
  return { closed, done, h };
};

/** Starts a sign-in and answers its id. */
const started = (again?: true) =>
  call(signIn, again === undefined ? who : { ...who, again }).pipe(
    Effect.map(({ sign_in_id: id }) => {
      assert.ok(id !== undefined, "the sign-in has an id");
      return id;
    })
  );

test("a connected account whose Reconnect is ended stays connected, its session untouched, and nothing comes of the tab later", async () => {
  const { closed, done, h } = waiting();
  const session = {
    cookies: [{ name: "sid", value: "s-1" }],
    hosts: [new URL(site.origin).hostname],
    saved_at: at,
    storage: {},
  };
  h.kept.set("stand-in/personal", session);
  const result = await h.run(
    Effect.gen(function* reconnect() {
      yield* call(register, described);
      yield* saveAccount(working);
      const id = yield* started(true);
      assert.equal((yield* listed)?.active_sign_in, id);
      const answer = yield* call(endSignIn, { ...who, sign_in: id });
      const after = yield* listed;
      // Their button, pressed too late.
      done.resolve(true);
      yield* closed;
      const later = yield* listed;
      const again = yield* call(endSignIn, { ...who, sign_in: id });
      return { after, again, answer, later };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { after, again, answer, later } = result.success;
  assert.deepEqual(answer, { ended: true });
  assert.deepEqual(after, { ...working, active_sign_in: null });
  assert.deepEqual(later, after, "neither open again nor an outcome");
  assert.deepEqual(again, { ended: false });
  assert.deepEqual(h.kept.get("stand-in/personal"), session);
  assert.equal(h.unconfirmed.size, 0);
});

test("an account that needed its person needs them for the same reason, also after several tries", async () => {
  const { closed, h } = waiting();
  const result = await h.run(
    Effect.gen(function* tries() {
      yield* call(register, described);
      yield* saveAccount(signedOut);
      const first = yield* started();
      const second = yield* started();
      const old = yield* call(endSignIn, { ...who, sign_in: first });
      const during = yield* listed;
      const answer = yield* call(endSignIn, { ...who, sign_in: second });
      yield* closed;
      return { after: yield* listed, answer, during, first, old, second };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { after, answer, during, first, old, second } = result.success;
  assert.deepEqual(old, { ended: false }, "the first was replaced");
  assert.equal(during?.active_sign_in, second);
  assert.deepEqual(answer, { ended: true });
  assert.deepEqual(after, {
    ...signedOut,
    active_sign_in: null,
    // The replaced one's outcome, as before; none of the ended one.
    sign_ins: [{ id: first, state: "needs_person", why: "sign_in_incomplete" }],
  });
});

test("a new account is not removed, and says that it was never signed in", async () => {
  const { closed, h } = waiting();
  const result = await h.run(
    Effect.gen(function* fresh() {
      yield* call(register, described);
      const id = yield* started();
      const answer = yield* call(endSignIn, { ...who, sign_in: id });
      yield* closed;
      return { after: yield* listed, answer };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { after, answer } = result.success;
  assert.deepEqual(answer, { ended: true });
  assert.equal(after?.state, "needs_person");
  assert.equal(after.why, "never_signed_in");
  assert.equal(after.active_sign_in, null);
  assert.equal(after.sign_ins, undefined);
  assert.equal(h.kept.size, 0);
});

test("a sign-in the site is being asked about is not ended, and connects the account", async () => {
  const asked = Promise.withResolvers<true>();
  const release = Promise.withResolvers<true>();
  let isDone = false;
  const browser = fakeBrowser({
    send: async () => {
      if (isDone) {
        asked.resolve(true);
        await release.promise;
      }
      return new Response('<main data-user="personal">Account</main>');
    },
  });
  browser.person = async () => {
    isDone = true;
    return await Promise.resolve(true);
  };
  const h = harness({ browser });
  const result = await h.run(
    Effect.gen(function* checking() {
      yield* call(register, describeStandIn("https://shop.example.com"));
      const id = yield* started();
      yield* Effect.promise(async () => await asked.promise);
      const answer = yield* call(endSignIn, { ...who, sign_in: id });
      const during = yield* listed;
      release.resolve(true);
      const after = yield* until(
        "the account to connect",
        listed,
        (row) => row?.state === "connected"
      );
      return { after, answer, during, id };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { after, answer, during, id } = result.success;
  assert.deepEqual(answer, { ended: false });
  assert.equal(during?.active_sign_in, id, "it goes on");
  assert.deepEqual(after?.sign_ins, [{ id, state: "connected" }]);
});

test("a login only the ended sign-in brought may sign in another account", async () => {
  const { closed, h } = waiting();
  const result = await h.run(
    Effect.gen(function* withLogin() {
      yield* call(register, described);
      yield* saveAccount(signedOut);
      // The vault has neither, so the person is asked in a tab.
      const { sign_in_id: id } = yield* call(signIn, { ...who, login });
      const bound = yield* Effect.result(
        loginAllowed(described, "other", login, true)
      );
      yield* call(endSignIn, { ...who, sign_in: id ?? "" });
      yield* closed;
      yield* loginAllowed(described, "other", login, true);
      return { after: yield* listed, bound };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.bound._tag, "Failure", "held while it was open");
  assert.deepEqual(result.success.after, {
    ...signedOut,
    active_sign_in: null,
  });
});

const overtaken: readonly {
  readonly earlier: Account;
  readonly first: typeof signIn.input.Type;
  readonly was: string;
}[] = [
  { earlier: signedOut, first: who, was: "that needed its person" },
  {
    earlier: working,
    first: { ...who, again: true, login },
    was: "that works, whose first try is still at the vault",
  },
];

test.each(overtaken)(
  "a second sign-in, started before the first one's tab is open and then ended, leaves an account $was as it was",
  async ({ earlier, first }) => {
    const opening = Deferred.makeUnsafe<true>();
    const release = Deferred.makeUnsafe<true>();
    const browser = fakeBrowser({
      beforeOpen: () =>
        Effect.gen(function* firstOpen() {
          if (yield* Deferred.succeed(opening, true)) {
            yield* Deferred.await(release);
          }
        }),
    });
    const { closed, h } = waiting({ browser });
    const result = await h.run(
      Effect.gen(function* twoStarts() {
        yield* call(register, described);
        yield* saveAccount(earlier);
        const old = yield* Effect.forkChild(Effect.result(call(signIn, first)));
        yield* Deferred.await(opening);
        const id = yield* started();
        const answer = yield* call(endSignIn, { ...who, sign_in: id });
        const after = yield* listed;
        // Nothing the first brought is held for the account any more.
        yield* loginAllowed(described, "other", login, true);
        yield* Deferred.succeed(release, true);
        const late = yield* Fiber.join(old);
        yield* closed;
        return { after, answer, late, later: yield* listed };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const { after, answer, late, later } = result.success;
    assert.deepEqual(answer, { ended: true });
    assert.deepEqual(after, { ...earlier, active_sign_in: null });
    assert.equal(late._tag, "Failure", "the first does not come back");
    assert.deepEqual(later, after);
  }
);

test("a sign-in that began while the answer was lost does not hide what the account was before it", async () => {
  let isLost = false;
  const { closed, h } = waiting({
    answerLost: ({ functionId, payload }) =>
      isLost &&
      functionId === "state::compare-and-set" &&
      JSON.stringify(payload).includes("Sign-in in progress"),
  });
  const result = await h.run(
    Effect.gen(function* lost() {
      yield* call(register, described);
      yield* saveAccount(working);
      isLost = true;
      const first = yield* Effect.result(
        call(signIn, { ...who, again: true, login })
      );
      isLost = false;
      const during = yield* listed;
      const id = yield* started();
      const answer = yield* call(endSignIn, { ...who, sign_in: id });
      yield* closed;
      return { after: yield* listed, answer, during, first };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { after, answer, during, first } = result.success;
  assert.equal(first._tag, "Failure");
  assert.equal(during?.state, "signing_in", "the first start was stored");
  assert.deepEqual(answer, { ended: true });
  assert.deepEqual(after, { ...working, active_sign_in: null });
});

test("an account whose removal the store did not take never comes back as connected", async () => {
  let isDown = false;
  const { closed, h } = waiting({
    down: ({ functionId }) => isDown && functionId === "state::delete",
  });
  const result = await h.run(
    Effect.gen(function* halfRemoved() {
      yield* call(register, described);
      yield* saveAccount(working);
      yield* call(signIn, { ...who, again: true, login });
      isDown = true;
      yield* call(signOut, who);
      isDown = false;
      const left = yield* listed;
      const id = yield* started();
      const answer = yield* call(endSignIn, { ...who, sign_in: id });
      yield* closed;
      return { after: yield* listed, answer, left };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { after, answer, left } = result.success;
  assert.ok(left !== undefined, "the store still has the account");
  assert.deepEqual(answer, { ended: true });
  assert.equal(after?.state, "needs_person");
  assert.equal(after.why, "sign_in_incomplete");
});

test("a save that lands while its answer is lost ends the sign-in all the same", async () => {
  let isLost = false;
  const { closed, h } = waiting({
    answerLost: ({ functionId }) =>
      isLost && functionId === "state::compare-and-set",
  });
  const result = await h.run(
    Effect.gen(function* lost() {
      yield* call(register, described);
      yield* saveAccount(signedOut);
      const id = yield* started();
      isLost = true;
      const answer = yield* call(endSignIn, { ...who, sign_in: id });
      isLost = false;
      yield* closed;
      return { after: yield* listed, answer };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    after: { ...signedOut, active_sign_in: null },
    answer: { ended: true },
  });
});

test("only an account manager ends a sign-in, the site's own worker does not", async () => {
  const h = harness({ caller: "shop", owners: { "stand-in": "shop" } });
  const refused = await Effect.runPromise(
    Effect.gen(function* owner() {
      yield* call(register, described);
      return yield* Effect.flip(call(endSignIn, { ...who, sign_in: "any" }));
    }).pipe(Effect.provide(h.worker))
  );
  assert.ok(refused._tag === "NotAllowed", JSON.stringify(refused));
  assert.match(refused.reason, /account manager/u);
});

/** A sign-in whose tab waits, as its record names it. */
const open: Account = { ...who, attempt: "open", state: "signing_in" };

test("an account that cannot be put back leaves its sign-in waiting", async () => {
  const result = await harness().run(
    Effect.scoped(
      Effect.gen(function* unsaved() {
        yield* saveAccount(open);
        yield* waitsForPerson(open, Effect.succeed(false));
        const failed = yield* Effect.flip(
          endWait(open, Effect.fail("the store did not answer" as const))
        );
        const noticed = yield* waitOnce(open, Effect.succeed("noticed"));
        const checking = yield* endWait(open, Effect.void);
        const waits = yield* waitOnce(open, endWait(open, Effect.void));
        return { checking, failed, noticed, waits };
      })
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    checking: false,
    failed: "the store did not answer",
    noticed: "noticed",
    waits: true,
  });
});

test("a person noticed while their sign-in is being ended is not asked about any more", async () => {
  const result = await harness().run(
    Effect.scoped(
      Effect.gen(function* atOnce() {
        const saving = yield* Deferred.make<true>();
        const saved = yield* Deferred.make<true>();
        const noticed = yield* Deferred.make<true>();
        yield* saveAccount(open);
        yield* waitsForPerson(open, Effect.succeed(false));
        const ending = yield* Effect.forkChild(
          endWait(
            open,
            Effect.gen(function* putBack() {
              yield* Deferred.succeed(saving, true);
              yield* Deferred.await(saved);
              yield* retireWait(Option.some(open), "ended");
            })
          )
        );
        yield* Deferred.await(saving);
        const wait = yield* Effect.forkChild(
          waitOnce(
            open,
            Deferred.succeed(noticed, true).pipe(Effect.as("noticed"))
          )
        );
        yield* Deferred.await(noticed);
        yield* Deferred.succeed(saved, true);
        return {
          ended: yield* Fiber.join(ending),
          wait: yield* Fiber.join(wait),
        };
      })
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { ended: true, wait: "replaced" });
});
