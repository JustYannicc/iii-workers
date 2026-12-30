// Asked for one service, the list answers every account that service's functions can use: a suite's
// that have it on, and those kept for another service its worker also sends as.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import { isServiceAccount } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { listAccountsLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import { listServicesLive } from "../src/services.ts";
import { connect, makeWorld, open } from "./harness.ts";
import type { WorldOptions } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const KEY = "one-token-for-all-0123456789";
provider.keys.set(KEY, { email: "ada@example.com", id: "u-token" });

/** What connect calls the token's account: it names a new one for whom the key is. */
const TOKEN_ACCOUNT = "ada-example-com";

const SUITE = { id: "office", name: "Office" };
const member = (id: string, more: Partial<Service> = {}): Service => ({
  ...provider.service,
  id,
  name: id,
  suite: SUITE,
  ...more,
});
const TOKEN: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "office-token",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Office token",
};
const issues = member("issues", { accounts_in: [TOKEN.id] });
const pages = member("pages", { accounts_in: [TOKEN.id] });

/** `issues` is from the worker that registered the token's service too, `pages` from another one. */
const OWNERS = { issues: "issues", "office-token": "issues", pages: "pages" };

const world = (options: WorldOptions = {}) => {
  const { close, run } = open(makeWorld(options));
  onTestFinished(close);
  return async <A, E>(effect: Parameters<typeof run<A, E>>[0]): Promise<A> => {
    const exit = await run(effect);
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
};

/** One account signed in with `issues` alone, and one that is a token. */
const both = Effect.gen(function* connected() {
  yield* services.set(pages.id, pages);
  provider.person = { email: "bo@example.com", id: "u-bo" };
  yield* connect(provider, "signed-in", issues);
  yield* services.set(TOKEN.id, TOKEN);
  yield* linkNewKeyLive.handler({ key: KEY, service: TOKEN.id });
});

/** What the list answers for a service: each account, and what else it is for. */
const listed = (service?: string) =>
  listAccountsLive
    .handler(service === undefined ? {} : { service })
    .pipe(
      Effect.map(({ accounts }) =>
        accounts.map((row) => [
          row.account,
          isServiceAccount(row) ? row.also_for : undefined,
        ])
      )
    );

/** Rows by account, whatever order they were connected in. */
const sorted = (rows: readonly (readonly unknown[])[]) =>
  rows.toSorted(([a], [b]) => String(a).localeCompare(String(b)));
const owned = Effect.provideService(PinnedOwners, OWNERS);

test("asked for a member of a suite, the list answers the suite's accounts that have it on", async () => {
  const [on, off, suite] = await world()(
    Effect.gen(function* members() {
      yield* services.set("pages", member("pages"));
      yield* connect(provider, "signed-in", member("issues"));
      return [
        yield* listed("issues"),
        yield* listed("pages"),
        yield* listed(SUITE.id),
      ] as const;
    }).pipe(owned)
  );
  assert.deepEqual(on, [["signed-in", undefined]]);
  assert.deepEqual(off, []);
  assert.deepEqual(suite, [["signed-in", undefined]]);
});

test("an account kept for another service is among those of each service that uses it, and says so", async () => {
  const seen = await world({ senders: { [TOKEN.id]: ["pages"] } })(
    Effect.gen(function* tokens() {
      yield* both;
      const { services: offered } = yield* listServicesLive.handler({});
      return {
        all: yield* listed(),
        issues: yield* listed("issues"),
        pages: yield* listed("pages"),
        said: offered.map(({ accounts, accounts_in: kept, id }) => [
          id,
          accounts,
          kept,
        ]),
        suite: yield* listed(SUITE.id),
        token: yield* listed(TOKEN.id),
      };
    }).pipe(owned)
  );
  const token = [TOKEN_ACCOUNT, ["issues", "pages"]];
  const signedIn = ["signed-in", undefined];
  assert.deepEqual(sorted(seen.issues), [token, signedIn]);
  assert.deepEqual(seen.pages, [token]);
  assert.deepEqual(seen.token, [token]);
  // Who asks for the suite means the suite: a worker reads its own accounts so.
  assert.deepEqual(seen.suite, [signedIn]);
  assert.deepEqual(sorted(seen.all), [token, signedIn]);
  assert.deepEqual(seen.said, [
    ["issues", ["signed-in"], [TOKEN.id]],
    [TOKEN.id, [TOKEN_ACCOUNT], undefined],
    ["pages", [], [TOKEN.id]],
  ]);
});

test("a description alone puts no account in a list: its worker has to be one that may send as it", async () => {
  const seen = await world()(
    Effect.gen(function* unlisted() {
      yield* both;
      return { pages: yield* listed("pages"), token: yield* listed(TOKEN.id) };
    }).pipe(owned)
  );
  assert.deepEqual(seen, { pages: [], token: [[TOKEN_ACCOUNT, ["issues"]]] });
});

test("the service that keeps the accounts cannot put them into another's list", async () => {
  const seen = await world({ senders: { [TOKEN.id]: ["pages"] } })(
    Effect.gen(function* pushed() {
      yield* both;
      yield* services.set("pages", member("pages"));
      yield* services.set(TOKEN.id, { ...TOKEN, accounts_in: ["pages"] });
      return yield* listed("pages");
    }).pipe(owned)
  );
  assert.deepEqual(seen, []);
});

test("a service nobody describes has no accounts", async () => {
  assert.deepEqual(
    await world()(both.pipe(Effect.andThen(listed("calendar")), owned)),
    []
  );
});
