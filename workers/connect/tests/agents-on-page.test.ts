// What the Connections page makes of the sign-in for agents: one line in the account's own list and
// no row of its own, nothing said of an account that has none, every page of a press counted before
// it, and one line with one button once it has ended.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { CurrentInvocation } from "iii-effect";
import { test } from "vitest";

import { findAccount, needsSignIn } from "../src/accounts.ts";
import { listAccountsLive } from "../src/functions.ts";
import { leaveOutServicesLive } from "../src/leave-out.ts";
import { addClientLive } from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { say } from "../src/said.ts";
import { listServicesLive } from "../src/services.ts";
import { chosenInput, pagesOf } from "../ui/src/choices.ts";
import { listedEnds } from "../ui/src/ends-accounts.ts";
import { endsLines } from "../ui/src/ends-words.ts";
import { wordsFor } from "../ui/src/failure-words.ts";
import { accountsFrom, appsFrom } from "../ui/src/one-flow/from-rows.ts";
import { signInFrom } from "../ui/src/one-flow/to-connect.ts";
import { offLine, untickedFor, usesFrom } from "../ui/src/one-flow/uses.ts";
import { signInsOf } from "../ui/src/suites.ts";
import type { SuiteRow } from "../ui/src/suites.ts";
import {
  agentsOf,
  both,
  inWorld,
  OWN,
  press,
  someoneElse,
} from "./agents-world.ts";
import { makeWorld } from "./harness.ts";

const ENDED =
  "Agents need a new sign-in at Google. Gmail and the rest still work.";

const byPage = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, CurrentInvocation, {
    caller: {
      function: undefined,
      invocation: undefined,
      worker: "browser:console-1",
    },
    functionId: "test::page",
    invocationId: "test",
    recognised: Effect.succeed("recognised" as const),
    within: undefined,
  });

const listed = Effect.gen(function* listed() {
  const { accounts } = yield* listAccountsLive.handler({});
  const { clients } = yield* listClientsLive.handler({});
  const { services } = yield* listServicesLive.handler({});
  return signInsOf(services, accounts, clients);
}).pipe(byPage);

const google = Effect.gen(function* google() {
  const rows = yield* listed;
  const suite = rows.find(({ id }) => id === "google");
  const row = suite?.accounts.find(({ account }) => account === "main");
  assert.ok(suite !== undefined && row !== undefined);
  return { ids: rows.map(({ id }) => id), row, suite };
});

const statusOf = (suite: SuiteRow) => accountsFrom(suite).at(0)?.status;

/** An account with everything on but the sign-in for agents, as the page draws it. */
const withAll = async (agents: boolean, on: boolean) =>
  await inWorld(
    Effect.gen(function* before() {
      yield* press({
        service: "mail",
        services: ["mail", "dates", "forms", "projects"],
      });
      const { row, suite } = yield* google;
      return {
        said: {
          account: accountsFrom(suite).map(({ off, status }) => ({
            off,
            said: status.said,
            state: status.state,
          })),
          left: row.choice?.leftOut,
          line: offLine(suite, row),
        },
        uses: usesFrom(suite, row).map(({ id }) => id),
      };
    }),
    { agents, made: makeWorld({ agent_sign_in: on }) }
  );

test.each([
  // While no app has a second client there is nothing to sign in with, so nothing is offered.
  ["before the second client is added", false, []],
  ["on the day it is", true, [OWN]],
])("no account's row says anything %s", async (_when, agents, more) => {
  const off = await withAll(false, false);
  const on = await withAll(agents, true);
  assert.equal(off.said.line, undefined);
  assert.deepEqual(on.said, off.said);
  assert.deepEqual(on.uses, [...off.uses, ...more]);
});

const listedFor = (suite: SuiteRow, account: string) =>
  usesFrom(
    suite,
    suite.accounts.find((row) => row.account === account)
  ).map(({ id }) => id);

test("the line is there only for an account where it works", async () => {
  await inWorld(
    Effect.gen(function* works() {
      // Nothing on that has tools: asked for all the same, connect says so, and never opens the
      // account's own page instead, which would replace its grant.
      yield* press({ service: "forms", services: ["forms"] });
      assert.ok(!listedFor((yield* google).suite, "main").includes(OWN));
      const failure = yield* press({
        account: "main",
        service: "forms",
        services: [OWN],
      }).pipe(Effect.flip);
      assert.match(failure.message, /nothing to ask for/u);
      // The page says why, not that something went wrong.
      assert.match(wordsFor(failure), /has tools for agents/u);
      // Beside something else that is new, wherever that is kept, the rest goes on without it.
      const { pages } = yield* press({
        account: "main",
        service: "forms",
        services: ["projects", OWN],
      });
      assert.equal(pages.length, 1);
      assert.equal(pages[0]?.scopes?.includes("projects.read"), true);

      yield* press({ account: "main", service: "mail", services: ["mail"] });
      const { suite } = yield* google;
      assert.ok(listedFor(suite, "main").includes(OWN));
      // Not in the list a new account starts from: there it goes with an account that is there.
      assert.ok(!usesFrom(suite).some(({ id }) => id === OWN));

      // Another person through an app that has no client for agents.
      const plain = yield* addClientLive.handler({
        client_id: "plain-app",
        name: "Plain",
        suite: "google",
      });
      someoneElse();
      yield* press({
        account: "eve",
        client_ref: plain.client_ref,
        service: "mail",
        services: ["mail"],
      });
      const two = (yield* google).suite;
      assert.ok(!listedFor(two, "eve").includes(OWN));
      assert.ok(listedFor(two, "main").includes(OWN));
    })
  );
});

test("it is the last line of the list, unticked until somebody ticks it, and has no row", async () => {
  await inWorld(
    Effect.gen(function* drawn() {
      yield* press({ service: "mail", services: ["mail"] });
      const before = yield* google;
      const own = usesFrom(before.suite, before.row).at(-1);
      assert.equal(own?.id, OWN);
      assert.equal(own.name, "Google's tools for agents");
      assert.ok(untickedFor(before.suite, before.row, undefined).includes(OWN));
      yield* press({ account: "main", service: "mail", services: [OWN] });
      const { ids, row, suite } = yield* google;
      assert.ok(!ids.includes("google-agents"));
      assert.equal(usesFrom(suite, row).at(-1)?.on, true);
      assert.equal(row.partEnded, undefined);
      assert.equal(statusOf(suite)?.state, "connected");
    })
  );
});

test("both pages are counted before the press that turns on another service with tools", async () => {
  await inWorld(
    Effect.gen(function* counted() {
      yield* both;
      const { row, suite } = yield* google;
      const turningOn = (id: string) =>
        pagesOf(
          suite,
          chosenInput(suite, new Set([id]), { account: "main" }, row),
          row
        );
      const dates = turningOn("dates");
      assert.equal(dates.count, 2);
      assert.deepEqual(
        dates.apart.map(({ name }) => name),
        ["Google's tools for agents"]
      );
      assert.equal(turningOn("projects").count, 1);
    })
  );
});

test("ended, it is one line with one button on a row that stays connected, and at the top", async () => {
  await inWorld(
    Effect.gen(function* ended() {
      yield* both;
      const agents = yield* agentsOf;
      assert.ok(agents !== undefined);
      yield* needsSignIn(agents, "Google", say("credentials.removed"));
      const { row, suite } = yield* google;
      const status = statusOf(suite);
      assert.equal(status?.state, "connected");
      assert.equal(status.said, ENDED);
      assert.deepEqual(status.fix, { does: "part" });

      const lines = endsLines(
        listedEnds(
          [
            {
              apps: [],
              mcp: [],
              name: "Google",
              steps: [],
              suites: [suite],
              unserved: [],
            },
          ],
          { accounts: [], phases: {}, waiting: [] }
        ).map(({ shown }) => shown)
      );
      assert.equal(lines.length, 1);
      assert.equal(lines[0]?.button, "Sign in again");
      assert.match(lines[0].text, /agents need a new sign-in at Google/u);

      // Its button asks for this alone; signing the account in again asks for both, and says so.
      const part = signInFrom(suite, row, {
        asked: {},
        leftOut: [],
        part: true,
      });
      assert.equal(part.input.service, OWN);
      assert.equal(part.input.account, "main");
      const again = signInFrom(suite, row, { asked: {}, leftOut: [] });
      assert.equal(again.input.again, true);
      assert.equal(pagesOf(suite, again.input, row).count, 2);

      const { pages } = yield* press(part.input);
      assert.deepEqual(
        pages.map(({ app }) => app),
        ["agents-app"]
      );
      const after = yield* google;
      assert.equal(after.row.partEnded, undefined);
      assert.equal(statusOf(after.suite)?.fix, undefined);
      assert.equal((yield* findAccount("google", "main")).status, "connected");
    })
  );
});

test("the app says that it may have a client for agents, and how one is made", async () => {
  await inWorld(
    Effect.gen(function* apps() {
      yield* both;
      const [app] = appsFrom((yield* google).suite);
      assert.equal(app?.agents?.clientId, "agents-app");
      assert.equal(app.agents.secretSet, true);
      assert.match(app.agents.how, /AI-powered agent/u);
    })
  );
});

test("ended with nothing left on that it covers, the row says nothing of it", async () => {
  await inWorld(
    Effect.gen(function* uncovered() {
      yield* both;
      const agents = yield* agentsOf;
      assert.ok(agents !== undefined);
      yield* needsSignIn(agents, "Google", say("credentials.removed"));
      yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: ["mail"],
        service: "google",
      });
      const { row, suite } = yield* google;
      assert.equal(row.partEnded, undefined);
      assert.equal(statusOf(suite)?.fix, undefined);
    })
  );
});
