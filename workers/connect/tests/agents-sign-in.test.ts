// The sign-in agents use Google's own tools with, made in the same press as the account it belongs
// to and gone with it: a page of its own, the app's client for agents, what the tools of the
// services that are on need, and nothing of the account's own sign-in touched whatever it comes to.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { call } from "iii-effect";
import { memoryState, stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import {
  accountsOf,
  findAccount,
  findService,
  keyOf,
  needsSignIn,
  onOf,
  updateAccount,
} from "../src/accounts.ts";
import { recover } from "../src/check.ts";
import { isOAuth } from "../src/contracts.ts";
import { forgetPlaces, nameFor, nameToWrite } from "../src/declared-places.ts";
import { checkAccountsLive, removeAccountLive } from "../src/functions.ts";
import { leaveOutServicesLive } from "../src/leave-out.ts";
import {
  addClientLive,
  updateClientLive,
} from "../src/oauth-client-functions.ts";
import { clientsOf } from "../src/oauth-clients.ts";
import { Operator } from "../src/operator.ts";
import { say } from "../src/said.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import {
  ADA,
  agentsOf,
  appsAsked,
  asGoogle,
  both,
  inWorld,
  madeForTools,
  OWN,
  press,
  provider,
  someoneElse,
  SUITE,
  WHO,
  withholds,
} from "./agents-world.ts";
import { makeWorld, open } from "./harness.ts";
import type { World } from "./harness.ts";

test("one press asks for the account, then for agents: another client, the tools' permissions, the same person", async () => {
  await inWorld(
    Effect.gen(function* made() {
      const from = provider.clientIds.length;
      const { done, pages, review } = yield* press({
        service: "mail",
        services: ["mail", "forms", "projects", OWN],
      });
      // Told before the press, and last whatever the ids are.
      assert.equal(review.services.at(-1), "Google's tools for agents");
      assert.deepEqual(appsAsked({ pages }), [
        "the-app",
        "the-app",
        "agents-app",
      ]);
      assert.deepEqual(pages.at(-1), {
        app: "agents-app",
        before: "false",
        hint: ADA.id,
        scopes: [...WHO, "mail.tools", "mail.tools.write"].toSorted(),
      });
      assert.deepEqual(done.withheld, []);
      assert.deepEqual(provider.clientSecrets.slice(from), [
        "app-secret",
        "app-secret",
        "agents-secret",
      ]);
      const account = yield* findAccount("google", "main");
      const agents = yield* agentsOf;
      assert.deepEqual(Object.keys(onOf(account)).toSorted(), [
        "forms",
        "mail",
      ]);
      assert.equal(account.with_account, undefined);
      assert.equal(agents?.service, SUITE);
      assert.equal(agents.with_account, account.account_id);
      assert.deepEqual(agents.tools_for, madeForTools("mail"));
      assert.deepEqual(Object.keys(onOf(agents)), [OWN]);
      assert.equal(agents.client_ref, account.client_ref);
    })
  );
});

test("an account that is connected gets it on one page, and its own sign-in stays the one it was", async () => {
  await inWorld(
    Effect.gen(function* later() {
      yield* press({ service: "mail", services: ["mail"] });
      const before = yield* findAccount("google", "main");
      const { pages } = yield* press({
        account: "main",
        service: "mail",
        services: [OWN],
      });
      assert.deepEqual(appsAsked({ pages }), ["agents-app"]);
      const after = yield* findAccount("google", "main");
      assert.equal(after.grant_generation, before.grant_generation);
      assert.equal((yield* agentsOf)?.with_account, after.account_id);
    })
  );
});

/** Turns more on for the account that is there. */
const add = (...ids: string[]) =>
  press({ account: "main", service: "mail", services: ids });

test("another service with tools asks for agents too, one without does not, and nothing does unasked", async () => {
  await inWorld(
    Effect.gen(function* more() {
      const first = yield* press({ service: "mail", services: ["mail"] });
      assert.deepEqual(appsAsked(first), ["the-app"]);
      // Nobody asked for agents yet, so nothing does it by itself.
      assert.deepEqual(appsAsked(yield* add("dates")), ["the-app"]);
      yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: ["dates"],
        service: "google",
      });
      yield* add(OWN);
      assert.deepEqual((yield* agentsOf)?.tools_for, madeForTools("mail"));
      assert.deepEqual(appsAsked(yield* add("forms")), ["the-app"]);
      const { pages, review } = yield* add("dates");
      assert.deepEqual(appsAsked({ pages }), ["the-app", "agents-app"]);
      assert.equal(review.services.at(-1), "Google's tools for agents");
      assert.deepEqual(
        (yield* agentsOf)?.tools_for,
        madeForTools("dates", "mail")
      );
    })
  );
});

test("another person on the agents' page connects nothing there", async () => {
  await inWorld(
    Effect.gen(function* other() {
      yield* press(
        { service: "mail", services: ["mail", OWN] },
        Effect.sync(someoneElse)
      );
      assert.deepEqual(yield* accountsOf(SUITE), []);
      const account = yield* findAccount("google", "main");
      assert.equal(account.status, "connected");
    })
  );
});

test("only what was granted whole is covered, and nothing granted is no sign-in", async () => {
  await inWorld(
    Effect.gen(function* partly() {
      withholds("mail.tools.write");
      yield* press({ service: "mail", services: ["mail", "dates", OWN] });
      assert.deepEqual((yield* agentsOf)?.tools_for, madeForTools("dates"));
    })
  );
  await inWorld(
    Effect.gen(function* nothing() {
      withholds("mail.tools", "dates.tools");
      const { done } = yield* press({
        service: "mail",
        services: ["mail", "dates", OWN],
      });
      assert.deepEqual(done.withheld, ["Google's tools for agents"]);
      assert.deepEqual(yield* accountsOf(SUITE), []);
      const account = yield* findAccount("google", "main");
      assert.deepEqual(account.withheld, [OWN]);
      assert.deepEqual(Object.keys(onOf(account)).toSorted(), [
        "dates",
        "mail",
      ]);
    })
  );
});

test("a service taken out while the agents' page is open is not covered", async () => {
  await inWorld(
    Effect.gen(function* out() {
      yield* press(
        { service: "mail", services: ["mail", "dates", OWN] },
        leaveOutServicesLive.handler({
          account: "main",
          left_out: ["dates"],
          service: "google",
        })
      );
      assert.deepEqual((yield* agentsOf)?.tools_for, madeForTools("mail"));
    })
  );
});

/** Whether the token store holds a token of the account's sign-in for agents. */
const holdsToken = ({ secrets }: World) =>
  (secrets.get(tokenName(SUITE, "main")) ?? "").includes("access_token");

test("an account removed while the agents' page is open leaves no sign-in behind", async () => {
  const made = makeWorld({ agent_sign_in: true });
  await inWorld(
    Effect.gen(function* removed() {
      const failure = yield* press(
        { service: "mail", services: ["mail", OWN] },
        removeAccountLive.handler({ account: "main", service: "google" })
      ).pipe(Effect.flip);
      assert.match(failure.message, /was removed before it finished/u);
      assert.deepEqual(yield* accountsOf(), []);
      assert.ok(!holdsToken(made));
    }),
    { made }
  );
});

test("a client for agents removed while its page is open signs nobody in, and the account stays", async () => {
  const made = makeWorld({ agent_sign_in: true });
  await inWorld(
    Effect.gen(function* removed() {
      const [app] = (yield* clientsOf("google")).clients;
      const { done } = yield* press(
        { service: "mail", services: ["mail", OWN] },
        updateClientLive.handler({
          agents: "remove",
          client_ref: app?.client_ref ?? "",
          suite: "google",
        })
      );
      assert.deepEqual(done.withheld, ["Google's tools for agents"]);
      assert.equal(yield* agentsOf, undefined);
      assert.ok(!holdsToken(made));
      assert.equal((yield* findAccount("google", "main")).status, "connected");
    }),
    { made }
  );
});

test("a client for agents removed while its sign-in is saved leaves no sign-in and no token", async () => {
  const state = memoryState();
  const made = makeWorld({ agent_sign_in: true }, undefined, state);
  await inWorld(
    Effect.gen(function* removed() {
      const [app] = (yield* clientsOf("google")).clients;
      assert.ok(app?.agents !== undefined);
      const { agents: _gone, ...left } = app;
      const held: boolean[] = [];
      made.afterWrite = (name) => {
        if (name === tokenName(SUITE, "main")) {
          made.afterWrite = undefined;
          held.push(holdsToken(made));
          state(stateSet.id, {
            key: "google",
            scope: "connect.oauth-clients",
            value: { clients: [left] },
          });
        }
      };
      const { done } = yield* press({
        service: "mail",
        services: ["mail", OWN],
      });
      // Its token was there already: only the look at its client, just before the record, stops it.
      assert.deepEqual(held, [true]);
      assert.deepEqual(done.withheld, ["Google's tools for agents"]);
      assert.equal(yield* agentsOf, undefined);
      assert.ok(!holdsToken(made));
      assert.equal((yield* findAccount("google", "main")).status, "connected");
    }),
    { made }
  );
});

test("removing the account ends its sign-in for agents, and nothing makes either again", async () => {
  const made = makeWorld({ agent_sign_in: true });
  await inWorld(
    Effect.gen(function* removed() {
      yield* both;
      assert.ok(holdsToken(made));
      const name = tokenName(SUITE, "main");
      const kept = made.secrets.get(name);
      assert.ok(kept !== undefined);
      yield* removeAccountLive.handler({ account: "main", service: "google" });
      assert.deepEqual(yield* accountsOf(), []);
      assert.ok(!holdsToken(made));
      // Put back by hand, it is a token nobody has an account for.
      made.secrets.set(name, kept);
      yield* recover(name);
      assert.deepEqual(yield* accountsOf(), []);
    }),
    { made }
  );
});

test("what a token store that is away kept of it is ended by the next check, and covers nothing until then", async () => {
  const made = makeWorld({ agent_sign_in: true });
  await inWorld(
    Effect.gen(function* away() {
      yield* both;
      const name = tokenName(SUITE, "main");
      made.refuseWrites.add(name);
      yield* removeAccountLive.handler({ account: "main", service: "google" });
      const [left] = yield* accountsOf();
      assert.equal(left?.service, SUITE);
      assert.equal(left.tools_for, undefined);
      assert.deepEqual(onOf(left), {});
      // The same person signs in again: what is left is not taken for this account's.
      yield* press({ service: "mail", services: ["mail"] });
      assert.equal(yield* agentsOf, undefined);
      made.refuseWrites.delete(name);
      yield* checkAccountsLive.handler({});
      assert.deepEqual(yield* accountsOf(SUITE), []);
      assert.ok(!holdsToken(made));
    }),
    { made }
  );
});

test("leaving it out ends it alone, and the choice is not handed to the person's other accounts", async () => {
  await inWorld(
    Effect.gen(function* unticked() {
      yield* press({ service: "mail", services: ["mail", "projects", OWN] });
      yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: [OWN],
        service: "google",
      });
      assert.deepEqual(yield* accountsOf(SUITE), []);
      const account = yield* findAccount("google", "main");
      assert.deepEqual(account.left_out, [OWN]);
      assert.deepEqual(Object.keys(onOf(account)), ["mail"]);
      yield* removeAccountLive.handler({ account: "main", service: "google" });
      const cloud = yield* findAccount("google-cloud", "main");
      assert.equal(cloud.left_out, undefined);
    })
  );
});

test("signing in again asks for agents too only where that sign-in has ended", async () => {
  await inWorld(
    Effect.gen(function* again() {
      yield* both;
      const renew = press({ account: "main", again: true, service: "mail" });
      assert.deepEqual(appsAsked(yield* renew), ["the-app"]);
      const agents = yield* agentsOf;
      assert.ok(agents !== undefined);
      yield* needsSignIn(agents, "Google", say("credentials.removed"));
      const account = yield* findAccount("google", "main");
      assert.equal(account.status, "connected");
      assert.deepEqual(appsAsked(yield* renew), ["the-app", "agents-app"]);
      assert.equal((yield* agentsOf)?.status, "connected");
    })
  );
});

test("it is made with the account's own app or not at all", async () => {
  await inWorld(
    Effect.gen(function* apps() {
      const plain = yield* addClientLive.handler({
        client_id: "plain-app",
        name: "Plain",
        secret: { pasted: "plain-secret" },
        suite: "google",
      });
      const { done, pages } = yield* press({
        client_ref: plain.client_ref,
        service: "mail",
        services: ["mail", OWN],
      });
      // The default app has a client for agents; this account's has none.
      assert.deepEqual(appsAsked({ pages }), ["plain-app"]);
      assert.deepEqual(done.withheld, ["Google's tools for agents"]);
      assert.deepEqual(yield* accountsOf(SUITE), []);
      // Google was not asked, so nothing of the account is noted as not given.
      const account = yield* findAccount("google", "main");
      assert.equal(account.withheld, undefined);
    })
  );
});

test("a sign-in for agents belongs to one account by its id, not to whoever has its name", async () => {
  await inWorld(
    Effect.gen(function* named() {
      yield* both;
      const account = yield* findAccount("google", "main");
      yield* updateAccount(account, (current) => ({
        ...current,
        identity: { ...current.identity, id: "u-2" },
      }));
      assert.equal(yield* agentsOf, undefined);
      yield* updateAccount(account, () => account);
      const agents = yield* agentsOf;
      assert.ok(agents !== undefined);
      yield* updateAccount(agents, (current) => ({
        ...current,
        with_account: "00000000-0000-4000-8000-000000000009",
      }));
      assert.equal(yield* agentsOf, undefined);
    })
  );
});

test("without the switch a press that names it asks for nothing more", async () => {
  await inWorld(
    Effect.gen(function* off() {
      const { done, pages } = yield* both;
      assert.deepEqual(appsAsked({ pages }), ["the-app"]);
      assert.deepEqual(done.withheld, []);
    }),
    { agents: false, made: makeWorld() }
  );
});

test("nobody but the page hears of it: not a round of checks, not an account's news", async () => {
  const made = makeWorld({ agent_sign_in: true });
  await inWorld(
    Effect.gen(function* quiet() {
      yield* both;
      const round = yield* checkAccountsLive.handler({ force: true });
      assert.deepEqual(round.checked, ["google:main"]);
      const agents = yield* agentsOf;
      assert.ok(agents !== undefined);
      yield* needsSignIn(agents, "Google", say("credentials.removed"));
      yield* removeAccountLive.handler({ account: "main", service: "google" });
      withholds("mail.tools", "mail.tools.write");
      yield* both;
    }),
    { made }
  );
  const news = JSON.stringify(made.events);
  assert.match(news, /google/u);
  assert.ok(!/agent/iu.test(news), news);
});

test("a round that cannot read the account ends nothing of it", async () => {
  await inWorld(
    Effect.gen(function* unreadable() {
      yield* both;
      yield* call(stateSet, {
        key: keyOf("google", "main"),
        scope: "connect.accounts",
        value: { account: "main", service: "google" },
      });
      yield* checkAccountsLive.handler({});
      const [agents] = yield* accountsOf(SUITE);
      assert.deepEqual(agents?.tools_for, madeForTools("mail"));
    })
  );
});

/** Presses for both, and stops at the agents' page: its address. */
const atAgentsPage = Effect.gen(function* atAgentsPage() {
  const signIns = yield* SignIns;
  const mail = yield* findService("mail");
  assert.ok(isOAuth(mail));
  const url = yield* signIns.begin(mail, "main", ["mail", OWN]);
  const { next } = yield* signIns.finish(provider.consent(url));
  assert.ok(next !== undefined);
  return next;
});

test("a restart between the two pages loses nothing, and the answer still makes it", async () => {
  const made = makeWorld({ agent_sign_in: true });
  const next = await inWorld(atAgentsPage, { made });
  const again = open(made);
  onTestFinished(again.close);
  const exit = await again.run(
    Effect.gen(function* restarted() {
      const signIns = yield* SignIns;
      yield* signIns.revive(next.state, () => Effect.void);
      yield* signIns.finish(provider.consent(next.url));
      return yield* agentsOf;
    }).pipe(asGoogle)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value?.tools_for, madeForTools("mail"));
});

test("switched off while the agents' page is open, its answer makes nothing", async () => {
  await inWorld(
    Effect.gen(function* off() {
      const next = yield* atAgentsPage;
      const operator = yield* Operator;
      yield* (yield* SignIns)
        .finish(provider.consent(next.url))
        .pipe(
          Effect.provideService(Operator, { ...operator, agentSignIn: false })
        );
      assert.deepEqual(yield* accountsOf(SUITE), []);
      assert.equal((yield* findAccount("google", "main")).status, "connected");
    })
  );
});

test("switched off before the agents' page starts, the press ends with the account", async () => {
  await inWorld(
    Effect.gen(function* off() {
      const signIns = yield* SignIns;
      const mail = yield* findService("mail");
      assert.ok(isOAuth(mail));
      const url = yield* signIns.begin(mail, "main", ["mail", OWN]);
      const operator = yield* Operator;
      const { next } = yield* signIns
        .finish(provider.consent(url))
        .pipe(
          Effect.provideService(Operator, { ...operator, agentSignIn: false })
        );
      assert.equal(next, undefined);
      assert.equal((yield* findAccount("google", "main")).status, "connected");
    })
  );
});

test("it takes no number of the account's copied secrets, and its end frees none", async () => {
  await inWorld(
    Effect.gen(function* numbered() {
      const mail = yield* findService("mail");
      const handover = { readers: [], secret: "MAIL_{PLACE}_TOKEN" };
      const name = (account: string) => nameFor(mail, handover, account);
      yield* both;
      assert.equal(yield* nameToWrite(mail, handover, "main"), "MAIL_1_TOKEN");
      // One account so far: the next one gets the next number, whoever signs in for agents.
      assert.equal(yield* name("bo"), "MAIL_2_TOKEN");
      yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: [OWN],
        service: "google",
      });
      assert.deepEqual(yield* accountsOf(SUITE), []);
      yield* forgetPlaces;
      assert.equal(yield* name("main"), "MAIL_1_TOKEN");
      assert.equal(yield* name("bo"), "MAIL_2_TOKEN");
    })
  );
});
