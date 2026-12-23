// Before and during a sign-in by the person: whether it can start, said with its reason, and
// Continue pressed from an account manager's page as the tab's own banner presses it.
import assert from "node:assert/strict";

import { Effect, Exit, Scope } from "effect";
import { call } from "iii-effect";
import { afterAll, test } from "vitest";

import {
  canSignIn,
  continueSignIn,
  listAccounts,
  register,
  signIn,
} from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { waitsForPerson } from "../src/sign-in-ready.ts";
import { harness, until } from "./harness.ts";
import {
  describeStandIn,
  PASSWORD,
  startStandIn,
  USER,
} from "./stand-in/site.ts";
import type { StandIn } from "./stand-in/site.ts";

const site: StandIn = await startStandIn();
afterAll(async () => {
  await site.close();
});

const as = { account: "personal", site: "stand-in" };

test("a registered site with nothing in its way can start a sign-in", async () => {
  const h = harness();
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return yield* call(canSignIn, as);
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { ready: true });
});

test("a site nobody registered: an account manager hears why, anyone else is refused", async () => {
  const h = harness();
  const result = await h.run(
    Effect.gen(function* flow() {
      const manager = yield* call(canSignIn, { site: "asvz" });
      return { manager };
    })
  );
  // A call from a worker that manages no accounts, from outside any invocation of the shop.
  const other = await Effect.runPromise(
    Effect.result(call(canSignIn, { site: "asvz" })).pipe(
      Effect.provide(harness({ caller: "someone-else" }).worker)
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.manager.ready, false);
  assert.equal(result.success.manager.why, "unknown_site");
  assert.match(result.success.manager.reason ?? "", /asvz is not described/u);
  assert.ok(other._tag === "Failure", JSON.stringify(other));
  assert.equal(other.failure._tag, "UnknownSite");
});

test("a site the person put on a route that does not answer says so, naming the route", async () => {
  const h = harness({
    settings: { routes: { "stand-in": { egress: "home", runs_on: "engine" } } },
  });
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      return yield* call(canSignIn, as);
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.ready, false);
  assert.equal(result.success.why, "route_unavailable");
  assert.match(result.success.reason ?? "", /egress route home/u);
});

const signingIn = (first?: () => Promise<boolean>) => {
  const h = harness();
  let submitted = false;
  // The person signs in in the tab and leaves it there: they never press the tab's own banner.
  h.browser.person = async (tab) => {
    if (first !== undefined && h.browser.opened.count === 1) {
      return await first();
    }
    await Effect.runPromise(
      Effect.gen(function* person() {
        for (const [css, value] of [
          ["#email", USER],
          ["#pw", PASSWORD],
        ] as const) {
          const at = yield* tab.locate({ css }, true);
          if (at._tag === "Some") {
            yield* tab.type(value);
          }
        }
        const submit = yield* tab.locate({ css: "button[type=submit]" }, false);
        if (submit._tag === "Some") {
          yield* tab.click(submit.value);
        }
        submitted = true;
      })
    );
    // …and never presses the banner: only Continue from the page ends the wait.
    return await Effect.runPromise(Effect.never);
  };
  return { h, submitted: () => submitted };
};

test("Continue from the manager's page finishes a sign-in the person did in the tab", async () => {
  const { h, submitted } = signingIn();
  const result = await h.run(
    Effect.gen(function* flow() {
      yield* call(register, describeStandIn(site.origin));
      const before = yield* call(continueSignIn, as);
      const started = yield* call(signIn, as);
      assert.equal(started.state, "signing_in");
      yield* until(
        "the person to submit the form in the tab",
        Effect.sync(submitted),
        (done) => done
      );
      const pressed = yield* until(
        "Continue to find the tab waiting",
        call(continueSignIn, as),
        (out) => out.continued
      );
      const accounts = yield* until(
        "the account to turn connected",
        call(listAccounts, {}),
        (found) => found.accounts[0]?.state === "connected"
      );
      assert.ok(started.sign_in_id !== undefined);
      assert.deepEqual(accounts.accounts[0]?.sign_ins, [
        { id: started.sign_in_id, state: "connected" },
      ]);
      return { accounts, before, pressed };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, { continued: false });
  assert.deepEqual(result.success.pressed, { continued: true });
  assert.equal(result.success.accounts.accounts[0]?.state, "connected");
});

test("closing a previous sign-in leaves Continue on the reopened tab", async () => {
  const h = harness();
  const result = await h.run(
    Effect.scoped(
      Effect.gen(function* reopen() {
        yield* call(register, describeStandIn(site.origin));
        const old = yield* Scope.make();
        const first = { ...as, state: "signing_in" as const, attempt: "first" };
        const next = { ...first, attempt: "next" };
        yield* saveAccount(first);
        yield* waitsForPerson(first, Effect.succeed(false)).pipe(
          Scope.provide(old)
        );
        yield* saveAccount(next);
        yield* waitsForPerson(next, Effect.succeed(true));
        yield* Scope.close(old, Exit.void);
        return yield* call(continueSignIn, as);
      })
    )
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.continued, true);
});

test("a retired tab and its replacement each report an incomplete sign-in", async () => {
  const h = harness();
  const firstTab = Promise.withResolvers<boolean>();
  let waiting = false;
  h.browser.person = async () => {
    if (waiting) {
      return false;
    }
    waiting = true;
    return await firstTab.promise;
  };
  const result = await h.run(
    Effect.gen(function* twoTabs() {
      yield* call(register, describeStandIn(site.origin));
      const first = yield* call(signIn, as);
      yield* until(
        "the first tab to open",
        Effect.sync(() => waiting),
        Boolean
      );
      const second = yield* call(signIn, as);
      assert.ok(
        first.sign_in_id !== undefined && second.sign_in_id !== undefined
      );
      assert.notEqual(first.sign_in_id, second.sign_in_id);
      const listed = call(listAccounts, { site: as.site });
      yield* until(
        "the second refusal",
        listed,
        (found) =>
          found.accounts[0]?.sign_ins?.some(
            (entry) => entry.id === second.sign_in_id
          ) === true
      );
      firstTab.resolve(false);
      const both = yield* until(
        "both tab outcomes",
        listed,
        (found) => found.accounts[0]?.sign_ins?.length === 2
      );
      assert.deepEqual(
        both.accounts[0]?.sign_ins,
        [first, second].map((started) => ({
          id: started.sign_in_id,
          state: "needs_person",
          why: "sign_in_incomplete",
        }))
      );
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

test("an older tab timing out leaves a newer completed sign-in connected", async () => {
  const finish = Promise.withResolvers<boolean>();
  const waiting = Promise.withResolvers<boolean>();
  const { h, submitted } = signingIn(async () => {
    waiting.resolve(true);
    return await finish.promise;
  });
  const result = await h.run(
    Effect.gen(function* reopen() {
      yield* call(register, describeStandIn(site.origin));
      const first = yield* call(signIn, as);
      yield* Effect.promise(async () => await waiting.promise);
      const second = yield* call(signIn, as);
      yield* until(
        "the second tab to sign in",
        Effect.sync(submitted),
        (done) => done
      );
      yield* call(continueSignIn, as);
      yield* until(
        "the newer account to connect",
        call(listAccounts, {}),
        (found) => found.accounts[0]?.state === "connected"
      );
      finish.resolve(false);
      yield* until(
        "both tabs to close",
        Effect.sync(() => h.browser.opened.open),
        (count) => count === 0
      );
      const { accounts } = yield* call(listAccounts, {});
      assert.deepEqual(accounts[0]?.sign_ins, [
        {
          id: first.sign_in_id,
          state: "needs_person",
          why: "sign_in_incomplete",
        },
        { id: second.sign_in_id, state: "connected" },
      ]);
      return accounts[0]?.state;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success, "connected");
});

test("a tab closed before Continue leaves an incomplete sign-in", async () => {
  const h = harness();
  h.browser.person = async (tab) => {
    h.browser.tabs.delete(tab.id);
    return await Promise.resolve(false);
  };
  const result = await h.run(
    Effect.gen(function* close() {
      yield* call(register, describeStandIn(site.origin));
      yield* call(signIn, as);
      return yield* until(
        "the closed tab to be noticed",
        call(listAccounts, {}),
        (found) => found.accounts[0]?.state === "needs_person"
      );
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.accounts[0]?.why, "sign_in_incomplete");
  assert.equal(h.kept.size, 0);
});

test("a manager reads the open tab and its time limit, and no tab once it is closed", async () => {
  const h = harness();
  const pressed = Promise.withResolvers<boolean>();
  h.browser.person = async () => await pressed.promise;
  const listed = call(listAccounts, { include_active: true }).pipe(
    Effect.map(({ accounts }) => accounts[0])
  );
  const result = await h.run(
    Effect.gen(function* open() {
      yield* call(register, describeStandIn(site.origin));
      const started = yield* call(signIn, as);
      const during = yield* listed;
      assert.equal(during?.active_sign_in, started.sign_in_id);
      assert.equal(during?.active_tab, started.tab);
      assert.ok(Date.parse(during?.active_until ?? "") > Date.now());
      h.browser.close();
      const after = yield* until(
        "the sign-in to end",
        listed,
        (row) => row?.active_sign_in === null
      );
      assert.equal(after?.active_tab, undefined);
      assert.equal(after?.active_until, undefined);
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
});
