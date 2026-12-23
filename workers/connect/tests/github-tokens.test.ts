// When a token gh got ends at GitHub (src/github-tokens.ts): once nothing here holds it, never while
// an account or the declared copy does, whatever goes wrong on the way.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { stateSet, stateSwap } from "iii-effect/state";
import { test, vi } from "vitest";

import { accountsOf, findService, services } from "../src/accounts.ts";
import { codeSignInLive } from "../src/code-sign-in.ts";
import { isOAuth } from "../src/contracts.ts";
import {
  checkAccountsLive,
  removeAccountLive,
  renameAccountLive,
} from "../src/functions.ts";
import { GitHubTokens } from "../src/github-tokens.ts";
import {
  FIRST,
  inOneSuite,
  madeUp,
  SECOND,
  waitForRevoked,
  world,
} from "./github-sign-in-world.ts";
import type { Intercept } from "./harness.ts";

const sweep = GitHubTokens.use((tokens) => tokens.sweep);

test("signing in again replaces the token and ends the old one at GitHub, without a sign-in", async () => {
  const { click, connect, ended, github, made } = await world();
  const { account } = await connect();
  const again = await click({ account });
  await github.enter(SECOND);
  assert.equal(await ended(again.attempt), "done");
  assert.equal(made.secrets.get("GH_TOKEN"), SECOND);
  await waitForRevoked(github, FIRST);
  assert.ok(github.people.has(SECOND));
});

test("another person's sign-in is not kept: theirs ends at GitHub, and the account stays", async () => {
  const { click, connect, ended, github, lines, made, run } = await world();
  const { account } = await connect();
  const again = await click({ account });
  await github.enter(SECOND, { id: 8, login: "grace" });
  assert.equal(await ended(again.attempt), "failed");
  assert.equal(made.secrets.get("GH_TOKEN"), FIRST);
  await waitForRevoked(github, SECOND);
  assert.ok(github.people.has(FIRST));
  // The one it kept was never to go, so nothing is said of it.
  await run(sweep);
  assert.ok(!lines.some((line) => line.includes("still in use here")));
});

test("removing the account ends its token at GitHub and takes the copy back, even with GitHub down", async () => {
  const { connect, github, made, run } = await world();
  const { account } = await connect();
  await run(removeAccountLive.handler({ account, service: "github" }));
  await waitForRevoked(github, FIRST);
  assert.equal(made.secrets.has("GH_TOKEN"), false);

  await connect(SECOND);
  github.state.down = true;
  await run(removeAccountLive.handler({ account, service: "github" }));
  assert.deepEqual(await run(accountsOf("github")), []);
  assert.equal(made.secrets.has("GH_TOKEN"), false);
});

/** Whether a call is a write of this kind of record. */
const writes = (asked: Parameters<Intercept>[0], id: string, scope: string) =>
  asked.functionId === id && JSON.stringify(asked.payload).includes(scope);

test("an account that was saved keeps its token, though what follows the save fails", async () => {
  const { click, ended, github, made, run } = await world(
    {},
    {
      intercept: (asked, proceed) =>
        writes(asked, stateSet.id, "connect.defaults")
          ? Effect.die(new Error("state away"))
          : proceed,
    }
  );
  const started = await click();
  await github.enter(FIRST);
  assert.equal(await ended(started.attempt), "done");
  await run(sweep);
  const [account] = await run(accountsOf("github"));
  assert.equal(account?.status, "connected");
  assert.deepEqual(github.revoked, []);
  assert.equal(made.secrets.get("GH_TOKEN"), FIRST);
});

test("an account whose write was answered with nothing keeps its token", async () => {
  let armed = true;
  const { click, ended, github, run } = await world(
    {},
    {
      intercept: (asked, proceed) => {
        if (armed && writes(asked, stateSwap.id, "connect.accounts")) {
          armed = false;
          return proceed.pipe(
            Effect.andThen(Effect.die(new Error("answer lost")))
          );
        }
        return proceed;
      },
    }
  );
  const started = await click();
  await github.enter(FIRST);
  await ended(started.attempt);
  await run(sweep);
  const [account] = await run(accountsOf("github"));
  assert.equal(account?.status, "connected");
  assert.deepEqual(github.revoked, []);
});

test("with the state worker away the sign-in ends at once, and its token when it is back", async () => {
  let away = false;
  const { click, ended, github, run } = await world(
    {},
    {
      intercept: (asked, proceed) =>
        away && asked.functionId.startsWith("state::")
          ? Effect.die(new Error("state away"))
          : proceed,
    }
  );
  const started = await click();
  away = true;
  await github.enter(FIRST);
  assert.equal(await ended(started.attempt), "failed");
  assert.deepEqual(github.revoked, []);
  away = false;
  await run(sweep);
  await waitForRevoked(github, FIRST);
});

test("the token the worker still reads stays until its copy is the new one", async () => {
  const { click, connect, ended, github, made, run } = await world();
  const { account } = await connect();
  made.refuseWrites.add("GH_TOKEN");
  const again = await click({ account });
  await github.enter(SECOND);
  assert.equal(await ended(again.attempt), "done");
  await run(sweep);
  assert.equal(made.secrets.get("GH_TOKEN"), FIRST);
  assert.deepEqual(github.revoked, []);
  made.refuseWrites.clear();
  await run(checkAccountsLive.handler({}));
  assert.equal(made.secrets.get("GH_TOKEN"), SECOND);
  await run(sweep);
  await waitForRevoked(github, FIRST);
});

test("a removed account's token that a copy still holds stays, and the log says so once", async () => {
  const { connect, github, lines, made, run } = await world();
  const { account } = await connect();
  made.refuseRemoves.add("GH_TOKEN");
  await run(removeAccountLive.handler({ account, service: "github" }));
  await run(sweep);
  await run(sweep);
  assert.deepEqual(github.revoked, []);
  assert.equal(
    lines.filter((line) => line.includes("still in use here")).length,
    1
  );
});

test("of two sign-ins saved for one account at once, only the one it has now lives on", async () => {
  const { click, connect, ended, github, made, run } = await world();
  const { account } = await connect();
  const one = await click({ account });
  const other = await run(
    codeSignInLive.handler({ account, service: "github" })
  );
  assert.notEqual(one.attempt, other.attempt);
  const tokens = [madeUp("secnd"), madeUp("third")];
  await github.enterEach(tokens);
  await ended(one.attempt);
  await ended(other.attempt);
  await run(sweep);
  const kept = made.secrets.get("GH_TOKEN") ?? "";
  assert.ok(tokens.includes(kept));
  // A sign-in is done before its token is looked at, so the other's may end after the sweep.
  await vi.waitFor(() => {
    assert.deepEqual([...github.people.keys()], [kept]);
  });
});

/**
 * Two codes for one new account: the second is asked for while the first one's account is being
 * written, and entered once the first is over.
 */
const twoCodes = async (afterFirst: Effect.Effect<void> = Effect.void) => {
  let held = false;
  const reached = Promise.withResolvers<null>();
  const release = Promise.withResolvers<null>();
  const made = await world(
    {},
    {
      intercept: (asked, proceed) => {
        if (held || !writes(asked, stateSwap.id, "connect.accounts")) {
          return proceed;
        }
        held = true;
        reached.resolve(null);
        return Effect.promise(async () => await release.promise).pipe(
          Effect.andThen(proceed),
          Effect.tap(() => afterFirst)
        );
      },
    }
  );
  const { click, ended, github, run } = made;
  const one = await click();
  await github.enter(FIRST);
  await reached.promise;
  await github.next();
  const other = await click();
  assert.notEqual(one.attempt, other.attempt);
  release.resolve(null);
  const first = await ended(one.attempt);
  await github.enter(SECOND);
  assert.equal(await ended(other.attempt), "done");
  await run(sweep);
  await waitForRevoked(github, SECOND);
  return { ...made, first };
};

test("of two codes for a new account, the later says connected too, and only its token ends", async () => {
  const { first, lines, made } = await twoCodes();
  assert.equal(first, "done");
  assert.equal(made.secrets.get("GH_TOKEN"), FIRST);
  // The first one's was never to go.
  assert.ok(!lines.some((line) => line.includes("still in use here")));
  assert.deepEqual(
    made.events.map(({ status }) => status),
    ["connected"]
  );
});

test("of two codes for a new account, the later writes the copy the first could not, its answer lost", async () => {
  const { first, made } = await twoCodes(Effect.die(new Error("answer lost")));
  assert.equal(first, "failed");
  assert.equal(made.secrets.get("GH_TOKEN"), FIRST);
});

test("the token of an account that already waited for a sign-in ends too", async () => {
  const { click, connect, ended, github, made } = await world();
  const { account } = await connect();
  made.changeAccount("github", account, (record) => ({
    ...record,
    status: "needs_sign_in",
  }));
  const again = await click({ account });
  await github.enter(SECOND);
  assert.equal(await ended(again.attempt), "done");
  await waitForRevoked(github, FIRST);
});

test("after connect started again a replaced or removed sign-in still ends at GitHub", async () => {
  const { click, connect, ended, github, restart, run } = await world();
  const { account } = await connect();
  await restart();
  const again = await click({ account });
  await github.enter(SECOND);
  assert.equal(await ended(again.attempt), "done");
  await waitForRevoked(github, FIRST);
  await restart();
  await run(removeAccountLive.handler({ account, service: "github" }));
  await run(sweep);
  assert.deepEqual(
    github.revoked.map(({ token }) => token),
    [FIRST, SECOND]
  );
});

test("a token stays while the copy of any service of the suite holds it", async () => {
  const { click, ended, github, made, run } = await world(
    {},
    { entries: inOneSuite }
  );
  const { account, attempt } = await click();
  await github.enter(FIRST);
  assert.equal(await ended(attempt), "done");
  await github.next();
  const admin = await run(
    codeSignInLive.handler({ account, service: "github-admin" })
  );
  await github.enter(SECOND);
  assert.equal(await ended(admin.attempt), "done");
  await github.next();
  await run(checkAccountsLive.handler({}));
  await run(sweep);
  assert.equal(made.secrets.get("GH_ADMIN"), SECOND);
  made.refuseWrites.add("GH_ADMIN");
  const third = madeUp("third");
  const again = await click({ account });
  await github.enter(third);
  assert.equal(await ended(again.attempt), "done");
  await run(checkAccountsLive.handler({}));
  await run(sweep);
  assert.equal(made.secrets.get("GH_ADMIN"), SECOND);
  assert.ok(github.people.has(SECOND));
});

test("renaming an account never ends its token, whenever connect looks", async () => {
  const looks: Promise<void>[] = [];
  let looked = false;
  let lookedDuring = false;
  const { connect, ended, github, made, run } = await world(
    {},
    {
      // The sign-in is under the new name already, and the account is not yet.
      intercept: (asked, proceed) => {
        if (
          looks.length === 0 &&
          made.secrets.has("connect.github.renamed") &&
          writes(asked, stateSwap.id, "connect.accounts")
        ) {
          const looking = async () => {
            await run(sweep);
            looked = true;
          };
          looks.push(looking());
          // Time enough to look, for one that did not wait for the rename to end.
          return Effect.sleep("500 millis").pipe(
            Effect.andThen(
              Effect.sync(() => {
                lookedDuring = looked;
              })
            ),
            Effect.andThen(proceed)
          );
        }
        return proceed;
      },
    }
  );
  await connect();
  const { attempt } = await run(
    codeSignInLive.handler({ account: "other", service: "github" })
  );
  await github.enter(SECOND, { id: 8, login: "grace" });
  assert.equal(await ended(attempt), "done");
  for (const [account, to] of [
    ["other", "renamed"],
    ["renamed", "other"],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- one after the other is the case
    await run(renameAccountLive.handler({ account, service: "github", to }));
  }
  assert.equal(looks.length, 1);
  assert.equal(lookedDuring, false);
  await Promise.all(looks);
  assert.deepEqual(github.revoked, []);
});

test("a token stays while a copy holds it whose service left the suite", async () => {
  const { click, ended, github, made, run } = await world(
    {},
    { entries: inOneSuite }
  );
  const { account, attempt } = await click();
  await github.enter(FIRST);
  assert.equal(await ended(attempt), "done");
  await github.next();
  const admin = await run(
    codeSignInLive.handler({ account, service: "github-admin" })
  );
  await github.enter(SECOND);
  assert.equal(await ended(admin.attempt), "done");
  await github.next();
  made.refuseRemoves.add("GH_ADMIN");
  await run(services.remove("github-admin"));
  const again = await click({ account });
  await github.enter(madeUp("third"));
  assert.equal(await ended(again.attempt), "done");
  await run(sweep);
  assert.equal(made.secrets.get("GH_ADMIN"), SECOND);
  assert.ok(github.people.has(SECOND));
});

test("a token gh got ends with its account, though the service signs in another way by then", async () => {
  const { connect, github, restart, run } = await world();
  const { account } = await connect();
  // From here on connect knows of the token only what it kept.
  await restart();
  const now = await run(findService("github"));
  assert.ok(isOAuth(now));
  await run(
    services.set("github", {
      ...now,
      auth: { ...now.auth, client: { type: "operator" } },
    })
  );
  await run(removeAccountLive.handler({ account, service: "github" }));
  await waitForRevoked(github, FIRST);
});

test("removing an account does not wait for a GitHub that never answers", async () => {
  const { connect, github, made, run } = await world();
  const { account } = await connect();
  github.state.silent = true;
  const began = performance.now();
  await run(removeAccountLive.handler({ account, service: "github" }));
  assert.ok(performance.now() - began < 10_000);
  assert.equal(made.secrets.has("GH_TOKEN"), false);
});
