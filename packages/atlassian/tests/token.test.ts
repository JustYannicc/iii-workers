// An account that is an API token beside one that is signed in: where its requests go, which of the
// two a call means, and what a person is told where a token does not reach.
import assert from "node:assert/strict";

import {
  AccountNotFound,
  getAccount,
  listAccounts,
  NotOwner,
  registerService,
  request,
  UnknownService,
} from "connect/contracts";
import { defineService } from "connect/service";
import { wentTo, withConnect } from "connect/testing";
import { Effect, Layer, Option, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { createLogger } from "evlog";
import { EvlogLogger, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { accountsOn, connectedNames, findAccount } from "../src/accounts.ts";
import { makeSiteLookup, TenantLookup } from "../src/sites.ts";
import { atlassian } from "../src/suite.ts";
import { tables } from "../src/tables.ts";
import {
  pathAtSite,
  sendingAs,
  TOKEN_SERVICE,
  tokenAccounts,
} from "../src/token.ts";

const jira = defineService(
  atlassian({ about: "Issues", id: "jira", name: "Jira", scopes: ["a"] })
);
const requests = sendingAs(jira, true);
/** One event for an effect run outside any function. */
const logged = Effect.provideService(EvlogLogger, createLogger());
const LINK = "https://engine.example.com/connect/start?service=";

test("a token's requests go to the site's own address, a sign-in's as they went", async () => {
  const { run, sent } = withConnect(
    Layer.empty,
    { body: { ok: true }, status: 200 },
    { account: { site: "example" }, service: tokenAccounts.service }
  );
  const params = { cloudId: "cloud-1", key: "A-1" };
  await run(
    requests
      .send({
        method: "GET",
        params,
        path: "/ex/jira/{cloudId}/rest/api/3/issue/{key}",
      })
      .pipe(logged)
  );
  await run(
    requests
      .sendWithHeaders({
        method: "GET",
        params: { cloudId: "cloud-1" },
        path: "/ex/confluence/{cloudId}/wiki/api/v2/pages",
        query: { limit: 5 },
      })
      .pipe(logged)
  );
  await run(
    requests
      .download({
        method: "GET",
        params: { cloudId: "cloud-1", id: "7", workspaceId: "w" },
        path: "/ex/jira/{cloudId}/jsm/assets/workspace/{workspaceId}/v1/icon/{id}/icon.png",
      })
      .pipe(logged)
  );
  await run(
    requests
      .sendHeld(
        {
          method: "POST",
          params: { cloudId: "cloud-1" },
          path: "/ex/jira/{cloudId}/rest/api/3/bulk/issues/move",
        },
        constUndefined
      )
      .pipe(logged)
      .pipe(logged)
  );
  assert.deepEqual(sent.map(wentTo), [
    "GET /rest/api/3/issue/A-1",
    "GET /wiki/api/v2/pages?limit=5",
    "GET /gateway/api/jsm/assets/workspace/w/v1/icon/7/icon.png",
    "POST /rest/api/3/bulk/issues/move",
  ]);
  assert.ok(sent.every(({ service }) => service === TOKEN_SERVICE));
  assert.equal(sendingAs(jira, false), jira);
});

test("every operation of a site has an address there, and Operations', which has none, is refused unsent", async () => {
  for (const table of Object.values(tables)) {
    for (const { path } of table.operations) {
      const at = pathAtSite(
        `${table.root === "api" ? "" : "/ex/jira/{cloudId}"}${path}`
      );
      assert.equal(at === undefined, table.root === "api", path);
      assert.doesNotMatch(at ?? "", /^\/ex\/|\{cloudId\}/u);
    }
  }
  const { run, sent } = withConnect(
    Layer.empty,
    { body: {}, status: 200 },
    { account: { site: "example" }, service: tokenAccounts.service }
  );
  const refused = await run(
    requests
      .send({
        method: "GET",
        params: { cloudId: "cloud-1" },
        path: "/jsm/ops/api/{cloudId}/v1/alerts",
      })
      .pipe(logged)
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure._tag === "ServiceUnavailable"
  );
  assert.match(
    refused.failure.message,
    /On-call, alerts and status pages.*API token does not reach them/u
  );
  assert.deepEqual(sent, []);
});

test("every file a token downloads is named at the site's address", () => {
  const { files = [] } = tokenAccounts.service.api;
  assert.ok(files.length > 0);
  for (const { path } of files) {
    assert.match(path, /^\/(?:rest|wiki|gateway\/api\/jsm\/assets)\//u);
    assert.doesNotMatch(path, /\{cloudId\}/u);
  }
});

test("a worker connect does not let send is told what the engine lacks", async () => {
  const connect = serve(
    implement(request, ({ service }) => Effect.fail(new NotOwner({ service })))
  ).pipe(Layer.provideMerge(testLayer()));
  const refused = await Effect.runPromise(
    requests
      .send({
        method: "GET",
        params: { cloudId: "cloud-1" },
        path: "/ex/jira/{cloudId}/rest/api/3/myself",
      })
      .pipe(logged, Effect.result, Effect.provide(connect))
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure._tag === "ServiceUnavailable"
  );
  assert.match(refused.failure.message, /CONNECT_SENDERS/u);
});

interface Row {
  readonly account: string;
  readonly default?: boolean;
  readonly services?: readonly string[];
  readonly status?: "connected" | "needs_sign_in";
}

/** connect with these accounts signed in and these tokens; without `tokens` it has no such service. */
const accountsIn = (signedIn: readonly Row[], tokens?: readonly Row[]) => {
  const rowsOf = (service: string) =>
    service === TOKEN_SERVICE ? tokens : signedIn;
  const rowOf = (service: string, given: Row) => {
    const isToken = service === TOKEN_SERVICE;
    const row = {
      account_id: `00000000-0000-4000-8000-${isToken ? "1" : "0"}00000000000`,
      connected_at: "2026-12-01T00:00:00.000Z",
      default: false,
      display_name: given.account,
      identity: { id: "u-1", name: given.account },
      labels: [],
      named: false,
      scopes: [],
      service: isToken ? TOKEN_SERVICE : "atlassian",
      services: [isToken ? TOKEN_SERVICE : "jira"],
      sign_in_url: `${LINK}${service}`,
      status: "connected" as const,
      ...given,
    };
    return isToken ? { ...row, secret: "secret://KEPT", site: "example" } : row;
  };
  const connect = serve(
    implement(listAccounts, ({ service = "" }) =>
      Effect.succeed({
        accounts: (rowsOf(service) ?? []).map((row) => rowOf(service, row)),
      })
    ),
    implement(getAccount, ({ account, service }) => {
      const rows = rowsOf(service);
      if (rows === undefined) {
        return Effect.fail(new UnknownService({ known: ["jira"], service }));
      }
      const found = rows.find((row) =>
        account === undefined ? row.default === true : row.account === account
      );
      return found === undefined
        ? Effect.fail(
            new AccountNotFound({
              account: account ?? "none",
              available: rows.map((row) => row.account),
              service,
              sign_in_url: `${LINK}${service}`,
            })
          )
        : Effect.succeed(rowOf(service, found));
    })
  );
  const layer = Layer.mergeAll(
    connect,
    Layer.succeed(TenantLookup, {
      cloudId: (host) =>
        Effect.succeed(
          host === "example.atlassian.net"
            ? Option.some("cloud-1")
            : Option.none()
        ),
    })
  ).pipe(Layer.provideMerge(testLayer()));
  return async <A, E>(effect: Effect.Effect<A, E, IIIWorker | TenantLookup>) =>
    await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(layer)));
};

const resolve = (account?: string, site?: string) =>
  makeSiteLookup(jira, "jira").pipe(
    Effect.flatMap((lookup) => lookup.resolve(account, site, "elsewhere")),
    logged
  );

test("a call that names no account goes as the default token when nobody is signed in", async () => {
  const run = accountsIn([], [{ account: "ada", default: true }]);
  const result = await run(resolve());
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    account: "ada",
    site: {
      id: "cloud-1",
      name: "example",
      url: "https://example.atlassian.net",
    },
    token: true,
  });
});

test("a name that is both a sign-in and a token is refused, not guessed", async () => {
  const run = accountsIn(
    [{ account: "work", default: true }],
    [{ account: "work", default: true }]
  );
  const result = await run(resolve("work"));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "SiteNotFound"
  );
  assert.match(
    result.failure.message,
    /Two Atlassian accounts are called work/u
  );
});

test("the accounts of a page and of the events are both kinds, a token beside the signed-in ones", async () => {
  const run = accountsIn(
    [
      { account: "work", default: true },
      { account: "wiki", services: ["confluence"] },
    ],
    [{ account: "ada", default: true }, { account: "work" }]
  );
  const rows = await run(accountsOn(jira));
  assert.ok(rows._tag === "Success");
  assert.deepEqual(
    rows.success.map(({ account, service }) => `${service}/${account}`),
    ["atlassian/work", "atlassian-token/ada", "atlassian-token/work"]
  );
  const names = await run(connectedNames(jira));
  assert.ok(names._tag === "Success");
  assert.deepEqual(names.success, ["work", "ada"]);
});

test("an account nobody has names both kinds; with none at all the link is the token's", async () => {
  const both = await accountsIn(
    [{ account: "work" }],
    [{ account: "ada" }]
  )(findAccount(jira)("gone"));
  assert.ok(both._tag === "Failure" && both.failure._tag === "AccountNotFound");
  assert.deepEqual(both.failure.available, ["work", "ada"]);
  assert.equal(both.failure.sign_in_url, `${LINK}jira`);
  const none = await accountsIn([], [])(findAccount(jira)(undefined));
  assert.ok(none._tag === "Failure" && none.failure._tag === "AccountNotFound");
  assert.equal(none.failure.sign_in_url, `${LINK}${TOKEN_SERVICE}`);
});

test("where connect knows no token service everything is as without one", async () => {
  const run = accountsIn([]);
  const none = await run(findAccount(jira)(undefined));
  assert.ok(none._tag === "Failure" && none.failure._tag === "AccountNotFound");
  assert.equal(none.failure.sign_in_url, `${LINK}jira`);
});

test("connect takes both descriptions, the sign-in's and the token's", () => {
  for (const { service } of [jira, tokenAccounts]) {
    Schema.decodeUnknownSync(registerService.input)(service);
  }
});
