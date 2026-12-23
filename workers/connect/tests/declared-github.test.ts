// A fixed-name copy for a GitHub app. The callback can move while the Allow page stays on Serve.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { workersList } from "../src/callees.ts";
import type { OAuthService } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { copies } from "../src/declared-copy-records.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import { BegunOnPage } from "../src/declared-gate.ts";
import { declaredStatusLive, registerDeclared } from "../src/declared.ts";
import { deliverAllowPageLive, deliverPageLive } from "../src/deliver-page.ts";
import { listAccountsLive, setDefaultAccountLive } from "../src/functions.ts";
import { setClientLive } from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { listServicesLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { declaredStanding, lostBySwitch } from "../ui/src/declared.ts";
import { accountsFrom, serviceFrom } from "../ui/src/one-flow/from-rows.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { SuiteRow } from "../ui/src/suites.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const APP_PAGE = "https://example.com/settings/apps/new";
const github: OAuthService = {
  api: provider.service.api,
  auth: {
    ...provider.service.auth,
    client: { type: "operator" },
    scopes: ["read:user", "repo"],
  },
  connecting: { app_from: { url: APP_PAGE } },
  id: "github",
  identity: { id: "id", name: "login", path: "/user" },
  name: "GitHub",
};

const declared = () =>
  Effect.provideService(Declared, {
    entries: judge(
      [
        {
          deliver_on_allow: { reader: "github", secret: "GH_TOKEN" },
          description: github,
          owner: "github",
        },
      ],
      true
    ),
    file: "read",
    loopback: true,
    outcomes: new Map(),
    suiteRefused: new Map(),
    workerRefused: new Set<string>(),
  });

const running = serve(
  implement(workersList, () =>
    Effect.succeed({ workers: [{ name: "github", status: "connected" }] })
  )
);

const row = Effect.gen(function* row() {
  const { services } = yield* listServicesLive.handler({});
  const { accounts } = yield* listAccountsLive.handler({});
  const { clients } = yield* listClientsLive.handler({});
  const [suite] = suitesOf(services, accounts, clients);
  assert.ok(suite);
  assert.equal(suite.name, "GitHub");
  assert.doesNotMatch(JSON.stringify(suite), /GH_TOKEN|secret:\/\//u);
  return suite;
});

/** What the row says of the account the server uses. */
const stateOf = (suite: SuiteRow) =>
  accountsFrom(suite).find(({ isDefault }) => isDefault === true)?.status.state;

const signInAs = (name: string) =>
  Effect.gen(function* signsIn() {
    const signIns = yield* SignIns;
    const start = yield* signIns
      .start(github, name, [], undefined, true)
      .pipe(Effect.provideService(BegunOnPage, true));
    yield* signIns.finish(provider.consent(start.url));
    yield* syncDeclared();
  });
const signIn = setClientLive
  .handler({ client_id: "example-app", service: github.id })
  .pipe(Effect.andThen(signInAs("main")));

const serveOrigin = (network: string) =>
  `https://connect.${network}.ts.net:8443`;
const SERVE = serveOrigin("example");
const FRONT = "https://auth.example.com";
const LOGIN = "operator@example.com";
const account = { account: "main", service: github.id };

const question = Effect.gen(function* question() {
  const refused = yield* deliverPageLive.handler({
    headers: {},
    query_params: account,
  });
  assert.equal(refused.status_code, 403);
  const page = yield* deliverPageLive.handler({
    headers: { "tailscale-user-login": LOGIN },
    query_params: account,
  });
  assert.equal(page.status_code, 200);
  assert.match(page.body, /example-login/u);
  assert.doesNotMatch(
    page.body,
    /GH_TOKEN|secret:\/\/|access-\d+|refresh-\d+/u
  );
  const action = /<form method="post" action="(?<url>[^"]+)"/u.exec(page.body)
    ?.groups?.url;
  assert.ok(action !== undefined);
  const url = new URL(action);
  assert.equal(url.origin, SERVE);
  const offer = url.searchParams.get("offer");
  assert.ok(offer !== null);
  return (origin: string, login: string) =>
    deliverAllowPageLive.handler({
      headers: { origin, "tailscale-user-login": login },
      query_params: { offer },
    });
});

test.each([
  { address: SERVE, tailnet: "" },
  { address: FRONT, tailnet: SERVE },
])(
  "a GitHub sign-in at $address waits for Allow on Serve",
  async ({ address, tailnet }) => {
    provider.person = { id: "101", email: "example-login" };
    const world = makeWorld({
      public_address: address,
      tailnet_url: tailnet,
      allow_logins: [LOGIN],
    });
    const { run, close } = open(world);
    onTestFinished(close);
    const absent = Effect.gen(function* absent() {
      assert.equal(world.secrets.has("GH_TOKEN"), false);
      assert.deepEqual(yield* copies.list, []);
    });
    const result = await run(
      Effect.gen(function* githubCopy() {
        yield* registerDeclared;
        const status = yield* declaredStatusLive.handler({});
        assert.deepEqual(status.services, [
          {
            deliver: "on_allow",
            id: github.id,
            outcome: "accepted",
            owner: "github",
            owner_running: "yes",
          },
        ]);
        const setup = yield* row;
        assert.equal(setup.needsApp?.redirect, `${address}/connect/callback`);
        assert.equal(setup.needsApp?.from?.url, APP_PAGE);
        yield* signIn;
        yield* absent;
        const waiting = yield* row;
        assert.equal(stateOf(waiting), "error");
        assert.equal(serviceFrom(waiting).cannotStart, undefined);
        assert.equal(waiting.accounts[0]?.deliveryPending, true);
        const review = waiting.accounts[0]?.review;
        assert.equal(
          review?.url,
          `${SERVE}/connect/deliver?service=github&account=main`
        );
        const answer = yield* question;
        assert.equal(
          (yield* answer(SERVE, "other@example.com")).status_code,
          403
        );
        yield* absent;
        assert.equal((yield* answer(FRONT, LOGIN)).status_code, 403);
        yield* absent;
        assert.equal((yield* answer(SERVE, LOGIN)).status_code, 200);
        assert.ok(provider.accessToken !== undefined);
        assert.equal(world.secrets.get("GH_TOKEN"), provider.accessToken);
        assert.deepEqual(world.readersOf.get("GH_TOKEN"), ["github"]);
        const [copy] = yield* copies.list;
        assert.equal(copy?.reviewed?.identity, "101");
        assert.ok(copy?.reviewed?.account_id !== undefined);
        const connected = yield* row;
        assert.equal(stateOf(connected), "connected");
        assert.equal(connected.accounts[0]?.review, undefined);
        const listed = yield* listAccountsLive.handler({});
        assert.equal(listed.accounts[0]?.delivers, true);
        assert.equal((yield* answer(SERVE, LOGIN)).status_code, 400);
        assert.deepEqual(yield* copies.list, [copy]);
        world.changeAccount(github.id, "main", (stored) => ({
          ...stored,
          identity: { id: "102", name: "another-login" },
        }));
        yield* syncDeclared();
        yield* absent;
        assert.deepEqual((yield* row).accounts[0]?.review, review);
      }).pipe(declared(), Effect.provide(running))
    );
    assert.ok(Exit.isSuccess(result), String(result));
  }
);

/** The person's Review and Allow of one account, on Serve. */
const allowOf = (name: string) =>
  Effect.gen(function* allows() {
    const page = yield* deliverPageLive.handler({
      headers: { "tailscale-user-login": LOGIN },
      query_params: { account: name, service: github.id },
    });
    const offer = /offer=(?<token>[\w-]+)/u.exec(page.body)?.groups?.token;
    assert.ok(offer !== undefined, page.body);
    const answered = yield* deliverAllowPageLive.handler({
      headers: { origin: SERVE, "tailscale-user-login": LOGIN },
      query_params: { offer },
    });
    assert.equal(answered.status_code, 200);
  });

/** What the page asks before `name` is made active. */
const asked = (name: string) =>
  Effect.gen(function* asks() {
    const suite = yield* row;
    const chosen = suite.accounts.find((each) => each.account === name);
    assert.ok(chosen !== undefined);
    return lostBySwitch(suite, chosen);
  });
const choose = (name: string) =>
  setDefaultAccountLive.handler({ account: name, service: github.id });

const ENDS =
  "GitHub stops working on this server at once, until you review and allow it for this account. Switching back needs a new Allow too.";

test("switching GitHub to another account says it stops, and the row waits until that one is allowed", async () => {
  const world = makeWorld({ allow_logins: [LOGIN], public_address: SERVE });
  const { run, close } = open(world);
  onTestFinished(close);
  const token = () => world.secrets.get("GH_TOKEN");
  const inUse = Effect.gen(function* inUse() {
    const suite = yield* row;
    assert.equal(stateOf(suite), "connected");
    assert.equal(declaredStanding(suite), "done");
    assert.ok(token() !== undefined);
  });
  const waits = Effect.gen(function* waits() {
    const suite = yield* row;
    assert.equal(token(), undefined);
    assert.equal(stateOf(suite), "error");
    assert.equal(declaredStanding(suite), "attention");
  });
  const result = await run(
    Effect.gen(function* twoAccounts() {
      yield* registerDeclared;
      provider.person = { email: "example-login", id: "101" };
      yield* signIn;
      yield* allowOf("main");
      const main = token();
      provider.person = { email: "other-login", id: "202" };
      yield* signInAs("second");
      yield* inUse;
      assert.equal(token(), main);

      assert.equal(yield* asked("second"), ENDS);
      yield* choose("second");
      yield* waits;
      // Nothing is running that switching back would stop.
      assert.equal(yield* asked("main"), undefined);
      yield* allowOf("second");
      yield* inUse;
      assert.notEqual(token(), main);

      // Back again: the first Allow ended with the first switch.
      assert.equal(yield* asked("main"), ENDS);
      yield* choose("main");
      yield* waits;
      yield* allowOf("main");
      yield* inUse;
      assert.equal(token(), main);
    }).pipe(declared(), Effect.provide(running))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("nothing is said to stop when the active account was never allowed, though its sign-in ran out", async () => {
  const world = makeWorld({ allow_logins: [LOGIN], public_address: SERVE });
  const { run, close } = open(world);
  onTestFinished(close);
  const result = await run(
    Effect.gen(function* neverAllowed() {
      yield* registerDeclared;
      provider.person = { email: "example-login", id: "101" };
      yield* signIn;
      provider.person = { email: "other-login", id: "202" };
      yield* signInAs("second");
      assert.equal(yield* asked("second"), undefined);
      world.changeAccount(github.id, "main", (stored) => ({
        ...stored,
        status: "needs_sign_in",
      }));
      assert.equal(yield* asked("second"), undefined);
      assert.equal(world.secrets.has("GH_TOKEN"), false);
    }).pipe(declared(), Effect.provide(running))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});
