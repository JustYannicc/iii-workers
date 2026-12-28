import assert from "node:assert/strict";

import { Effect, Exit, Option, Schema } from "effect";
import type { Layer } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import {
  modifyAccount,
  saveAccount,
  services,
  storedAccount,
} from "../src/accounts.ts";
import {
  functionsList,
  webAccountsList,
  webCanSignIn,
  webContinue,
  webForget,
  webSignIn,
  workersList,
} from "../src/callees.ts";
import type { WebState } from "../src/callees.ts";
import { getAccount } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import {
  getAccountLive,
  listAccountsLive,
  removeAccountLive,
  renameAccountLive,
  signInLive,
} from "../src/functions.ts";
import { startPageLive } from "../src/routes.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import {
  accountKey,
  stepAccounts,
  stepServices,
} from "../src/steps-records.ts";
import { applyWebState } from "../src/web-accounts.ts";
import { reconcileWebAccounts } from "../src/web-reconcile.ts";
import { webSessionLive } from "../src/web-session-custody.ts";
import {
  webCanSignInLive,
  webContinueLive,
  webSignInLive,
} from "../src/web-sign-in.ts";
import { pendingBeforeRead } from "../src/web-waits.ts";
import { expectWaiting, expectEnded } from "./attempt-checks.ts";
import { makeWorld, open, POSTED } from "./harness.ts";
import { renamedBefore } from "./renamed-before.ts";

const first = "https://shop.example.com";
const other = "https://shop.example.org";
const provider = "https://login.example.org";
const site = "shop";
const app = "shop-app";
const website: Service = {
  id: site,
  name: "Shop website",
  api: { base_url: first },
  auth: { type: "web_session", site },
  connecting: { part_of: app },
};
const application: Service = {
  id: app,
  name: "Shop",
  api: { base_url: first },
  auth: { type: "api_key", in: "header", name: "x-api-key" },
};
const work = { account: "work", service: app };
const web = { account: "work", service: site };
const renamed = { account: "office", service: app };
const chosen = { service: site, app_account: "work", origin: other };
const worker = "web-sessions";
const functions = [
  webSignIn,
  webAccountsList,
  webContinue,
  webForget,
  webCanSignIn,
].map(({ id }) => ({ function_id: id, worker_name: worker }));

const asCaller =
  (name: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(CurrentInvocation, {
        caller: { worker: name, function: undefined, invocation: undefined },
        functionId: "connect::web-sessions::session",
        invocationId: "test",
        recognised: Effect.succeed("recognised" as const),
        within: undefined,
      })
    );
const placeSession = webSessionLive
  .handler({ account: "work", site })
  .pipe(asCaller(worker));
const read = () => reconcileWebAccounts(site);

const saveApp = (account: string) =>
  saveAccount({
    service: app,
    account,
    connected_at: "2026-01-01T00:00:00Z",
    identity: { id: account, name: account },
    on: { [app]: first },
    scopes: [],
    status: "connected",
  });

const arrange = Effect.gen(function* register() {
  yield* services.set(site, website);
  yield* services.set(app, application);
  yield* saveApp("main");
  yield* saveApp("work");
});

const exercise = async (
  scenario: (control: {
    finish: (time: string) => void;
    timeout: (id: string, time: string) => void;
    starts: unknown[];
    report: (answer: WebState) => void;
  }) => Effect.Effect<
    void,
    unknown,
    Layer.Success<ReturnType<typeof makeWorld>["layer"]>
  >,
  immediate = false,
  separateDefault = false
) => {
  const world = makeWorld();
  const { close, run } = open(world);
  onTestFinished(close);
  const starts: unknown[] = [];
  let continued = false;
  let accounts: WebState[] = [];
  const keeper = serve(
    implement(functionsList, () => Effect.succeed({ functions })),
    implement(workersList, () =>
      Effect.succeed({ workers: [{ name: worker, status: "connected" }] })
    ),
    implement(
      webAccountsList,
      ({ site: asked, include_active: includeActive }) =>
        Effect.succeed({
          accounts:
            includeActive === true
              ? accounts
              : accounts.map(({ active_sign_in: _active, ...state }) => state),
          sites: [
            {
              site: "unrelated",
              origins: [provider],
              sign_in_at: { [provider]: first },
            },
            ...(asked === site
              ? [
                  {
                    site,
                    origins: [first, provider, other],
                    sign_in_at: separateDefault
                      ? { [other]: provider }
                      : { [other]: provider, [first]: provider },
                  },
                ]
              : []),
          ],
        })
    ),
    implement(webCanSignIn, () => Effect.succeed({ ready: true })),
    implement(webSignIn, ({ opening_id: _opening, ...input }) =>
      Effect.sync(() => {
        starts.push(input);
        continued = false;
        accounts = [{ site, account: input.account, state: "signing_in" }];
        return immediate
          ? { state: "connected" as const }
          : {
              state: "signing_in" as const,
              tab: "tab",
              sign_in_id: `tab-${starts.length}`,
            };
      })
    ),
    implement(webContinue, ({ account }) =>
      Effect.sync(() => {
        continued = account === "work";
        return { continued };
      })
    ),
    implement(webForget, () => Effect.succeed({ forgotten: true }))
  );
  const finish = (time: string) => {
    assert.ok(continued);
    accounts = [
      {
        site,
        account: "work",
        state: "connected",
        checked_at: time,
        sign_ins: [{ id: `tab-${starts.length}`, state: "connected" }],
      },
    ];
  };
  // A tab that expires after another tab connected the account has its own
  // result, but the keeper leaves the account and its check time alone.
  const timeout = (id: string, time: string) => {
    accounts = [
      {
        site,
        account: "work",
        state: "connected",
        checked_at: time,
        sign_ins: [
          { id: "tab-1", state: "connected" },
          { id, state: "needs_person", why: "sign_in_incomplete" },
        ],
      },
    ];
  };
  const exit = await run(
    Effect.andThen(
      arrange,
      scenario({
        finish,
        starts,
        timeout,
        report: (answer) => {
          accounts = [answer];
        },
      })
    ).pipe(
      Effect.provide(keeper),
      Effect.provideService(PinnedOwners, { [app]: site, [site]: site })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
};

test("only this site's exact homes reach sign-in, and omission keeps the default request", async () => {
  await exercise(({ starts }) =>
    Effect.gen(function* homes() {
      const ready = yield* webCanSignInLive.handler({ service: site });
      assert.deepEqual(ready.homes, [first, other]);
      assert.deepEqual(ready.apps, [{ account: "main" }, { account: "work" }]);
      for (const origin of [
        provider,
        `${other}/`,
        other.toUpperCase(),
        "https://unknown.example.org",
        "",
      ]) {
        const refused = yield* Effect.flip(
          webSignInLive.handler({ ...chosen, origin })
        );
        assert.equal(refused._tag, "SignInFailed");
        assert.match(refused.message, /Choose a website listed/u);
      }
      assert.ok(Option.isNone(yield* storedAccount(web)));
      assert.deepEqual(starts, []);
      yield* webSignInLive.handler(chosen);
      yield* webSignInLive.handler({ service: site });
      assert.deepEqual(starts, [
        { account: "work", site, origin: other },
        { account: "work", site },
      ]);
    })
  );
});

test("what is asked ahead for an app's account stays its own beside the website signed in for it", async () => {
  await exercise(({ finish }) =>
    Effect.gen(function* joined() {
      yield* webSignInLive.handler(chosen);
      yield* webContinueLive.handler(web);
      yield* placeSession;
      finish("2026-01-02T00:00:00Z");
      yield* read();
      const until = new Date(Date.now() + 3_600_000).toISOString();
      const asked = (input: string) => [
        { for: { id: "u-2", name: "Bo Lee" }, input, until },
      ];
      for (const [at, input] of [
        [work, "for-the-app"],
        [web, "for-the-website"],
      ] as const) {
        yield* modifyAccount(at, (record) =>
          Option.some({ ...record, inputs_ahead: asked(input) })
        );
      }

      const { accounts } = yield* listAccountsLive.handler({});
      const told = accounts.map((row) => ({
        at: `${row.service}/${row.account}`,
        for_app: "app_account" in row ? row.app_account : undefined,
        inputs: "inputs_ahead" in row ? row.inputs_ahead : undefined,
      }));
      assert.deepEqual(
        told.toSorted((one, two) => one.at.localeCompare(two.at)),
        [
          { at: `${app}/main`, for_app: undefined, inputs: undefined },
          {
            at: `${app}/work`,
            for_app: undefined,
            inputs: asked("for-the-app"),
          },
          {
            at: `${site}/work`,
            for_app: "work",
            inputs: asked("for-the-website"),
          },
        ].toSorted((one, two) => one.at.localeCompare(two.at))
      );
    })
  );
});

test("a worker sign-in sharing an app label inherits neither its website nor its identity", async () => {
  await exercise(({ finish }) =>
    Effect.gen(function* sharedLabel() {
      yield* webSignInLive.handler(chosen);
      yield* webContinueLive.handler(web);
      yield* placeSession;
      finish("2026-01-02T00:00:00Z");
      yield* read();

      const regular = yield* getAccountLive.handler(work);
      const encoded = Schema.encodeSync(getAccount.output)(regular);
      const decoded = Schema.decodeUnknownSync(getAccount.output)(encoded);
      assert.deepEqual(decoded.web_accounts, { shop: "work" });
      const listed = yield* listAccountsLive.handler({ service: app });
      assert.ok(listed.accounts.every((row) => !("web_accounts" in row)));
      // Which app account a website is for is told to connect's own page alone.
      const sites = yield* listAccountsLive
        .handler({ service: site })
        .pipe(asCaller("another-worker"));
      assert.ok(sites.accounts.every((row) => !("app_account" in row)));
      const seen = yield* listAccountsLive.handler({ service: site });
      assert.deepEqual(
        seen.accounts.map((row) => "app_account" in row && row.app_account),
        ["work"]
      );

      yield* stepServices.set(app, {
        id: app,
        kept: "on_machine",
        name: application.name,
        worker: site,
      });
      yield* stepAccounts.set(accountKey(app, work.account), {
        ...work,
        connected_at: "2026-01-03T00:00:00Z",
        identity: { id: "private", name: "Private login" },
        status: "connected",
      });
      const expected = { ...work, display_name: "work", status: "connected" };
      assert.deepEqual(yield* getAccountLive.handler(work), expected);
      const rows = yield* listAccountsLive.handler({ service: app });
      assert.deepEqual(
        rows.accounts.filter((row) => row.account === work.account),
        [expected]
      );
    })
  );
});

test("a website belongs to the chosen app id through Continue, reconnect, rename, removal and name reuse", async () => {
  await exercise(({ finish, starts }) =>
    Effect.gen(function* linked() {
      const before = yield* getAccountLive.handler(work);
      const start = yield* webSignInLive.handler(chosen);
      assert.equal(start.state, "signing_in");
      yield* expectWaiting(start.attempt, site);
      yield* read();
      assert.equal(
        (yield* getAccountLive.handler(work)).web_accounts,
        undefined
      );
      yield* webContinueLive.handler(web);
      yield* read();
      yield* expectWaiting(start.attempt, site);
      assert.equal(
        (yield* getAccountLive.handler(work)).web_accounts,
        undefined
      );
      yield* placeSession;
      finish("2026-01-02T00:00:00Z");
      yield* read();
      assert.deepEqual((yield* getAccountLive.handler(work)).web_accounts, {
        shop: "work",
      });
      assert.equal(
        (yield* getAccountLive.handler({ service: app, account: "main" }))
          .web_accounts,
        undefined
      );
      yield* renamedBefore(app, "work", "office");
      yield* saveApp("work");
      const after = yield* getAccountLive.handler(renamed);
      assert.equal(after.account_id, before.account_id);
      assert.deepEqual(after.web_accounts, { shop: "work" });
      assert.equal(
        (yield* getAccountLive.handler(work)).web_accounts,
        undefined
      );
      assert.equal(
        (yield* Effect.flip(
          webSignInLive.handler({ ...chosen, account: "work", again: true })
        ))._tag,
        "SignInFailed"
      );
      assert.equal(
        (yield* Effect.flip(removeAccountLive.handler(renamed)))._tag,
        "ServiceUnavailable"
      );
      assert.deepEqual((yield* getAccountLive.handler(renamed)).web_accounts, {
        shop: "work",
      });
      const retry = yield* webSignInLive.handler({
        ...web,
        origin: first,
        again: true,
      });
      assert.notEqual(retry.attempt, start.attempt);
      yield* expectWaiting(retry.attempt, site);
      assert.equal((yield* getAccountLive.handler(web)).status, "connected");
      assert.deepEqual(starts, [
        { account: "work", site, origin: other },
        { account: "work", site, origin: first, again: true },
      ]);
      yield* webContinueLive.handler(web);
      finish("2026-01-02T00:00:00Z");
      yield* read();
      assert.equal(
        (yield* getAccountLive.handler(renamed)).web_accounts,
        undefined
      );
      yield* expectWaiting(retry.attempt, site);
      finish("2026-01-03T00:00:00Z");
      yield* read();
      yield* expectEnded(retry.attempt, site, { account: "work" });
      assert.deepEqual((yield* getAccountLive.handler(renamed)).web_accounts, {
        shop: "work",
      });
      const listed = yield* listAccountsLive.handler({});
      assert.ok(!JSON.stringify(listed).includes("web_app"));
      yield* removeAccountLive.handler(web);
      const kept = yield* getAccountLive.handler(renamed);
      assert.equal(kept.web_accounts, undefined);
      assert.equal(kept.account_id, before.account_id);
      assert.equal(kept.status, "connected");
      yield* removeAccountLive.handler(renamed);
      assert.ok(Option.isNone(yield* storedAccount(renamed)));
    })
  );
});

test("only the pending tab's timeout restores a website the keeper kept connected", async () => {
  await exercise(({ finish, timeout }) =>
    Effect.gen(function* lateTimeout() {
      const checked = "2026-01-02T00:00:00Z";
      yield* webSignInLive.handler(chosen);
      yield* webContinueLive.handler(web);
      yield* placeSession;
      finish(checked);
      yield* read();
      const retry = yield* webSignInLive.handler({ ...web, again: true });
      timeout("another-tab", checked);
      yield* read();
      yield* expectWaiting(retry.attempt, site);
      assert.equal(
        (yield* getAccountLive.handler(work)).web_accounts,
        undefined
      );
      const listed = yield* listAccountsLive.handler({});
      assert.ok(!JSON.stringify(listed).includes("tab-2"));
      timeout("tab-2", checked);
      yield* read();
      assert.equal((yield* getAccountLive.handler(web)).status, "connected");
      assert.deepEqual((yield* getAccountLive.handler(work)).web_accounts, {
        shop: "work",
      });
      yield* expectEnded(retry.attempt, site, {
        key: "web-accounts.reason.sign-in-incomplete",
      });
    })
  );
});

test("a paired website cannot finish on the start response", async () => {
  await exercise(
    () =>
      Effect.gen(function* immediate() {
        const refused = yield* Effect.flip(webSignInLive.handler(chosen));
        assert.equal(refused._tag, "SignInFailed");
        assert.ok(Option.isNone(yield* storedAccount(web)));
        assert.equal(
          (yield* getAccountLive.handler(work)).web_accounts,
          undefined
        );
      }),
    true
  );
});

test("a website cannot claim an old account by name or pair across owners", async () => {
  await exercise(({ starts }) =>
    Effect.gen(function* refuse() {
      const different = yield* Effect.flip(
        webSignInLive.handler(chosen).pipe(
          Effect.provideService(PinnedOwners, {
            [site]: site,
            [app]: "elsewhere",
          })
        )
      );
      assert.equal(different._tag, "SignInFailed");
      const blocked = yield* webCanSignInLive.handler({ service: site }).pipe(
        Effect.provideService(PinnedOwners, {
          [site]: site,
          [app]: "elsewhere",
        })
      );
      assert.equal(blocked.ready, false);
      assert.equal(blocked.apps, undefined);
      const absent = yield* Effect.flip(
        webSignInLive.handler({ ...chosen, app_account: "unknown" })
      );
      assert.equal(absent._tag, "SignInFailed");
      yield* saveAccount({
        service: site,
        account: "work",
        connected_at: "2026-01-01T00:00:00Z",
        identity: { id: "shop:work", name: "work" },
        on: { [site]: first },
        scopes: [],
        status: "connected",
      });
      const legacy = yield* Effect.flip(webSignInLive.handler(chosen));
      assert.equal(legacy._tag, "SignInFailed");
      assert.deepEqual(starts, []);
      assert.equal(
        (yield* getAccountLive.handler(work)).web_accounts,
        undefined
      );
    })
  );
});

test("a reused app name gets a free website without taking the original link", async () => {
  await exercise(({ starts }) =>
    Effect.gen(function* reuse() {
      yield* webSignInLive.handler(chosen);
      yield* renamedBefore(app, "work", "office");
      yield* saveApp("work");
      const next = yield* webSignInLive.handler(chosen);
      assert.equal(next.account, "work-2");
      assert.deepEqual(starts, [
        { account: "work", site, origin: other },
        { account: "work-2", site, origin: other },
      ]);
      const ready = yield* webCanSignInLive.handler({ service: site });
      assert.deepEqual(ready.apps, [
        { account: "main" },
        { account: "office", website: "work" },
        { account: "work", website: "work-2" },
      ]);
    })
  );
});

test("a website account shown under an app account's name leaves that one's website a free name", async () => {
  await exercise(() =>
    Effect.gen(function* titled() {
      yield* webSignInLive.handler({ app_account: "main", service: site });
      yield* renameAccountLive.handler({
        account: "main",
        service: site,
        to: "work",
      });
      const start = yield* webSignInLive.handler(chosen);
      assert.equal(start.account, "work-2");
    })
  );
});

test("an expired app sign-in keeps its link and allows website reconnect but no new pairing", async () => {
  await exercise(({ starts }) =>
    Effect.gen(function* expired() {
      yield* webSignInLive.handler(chosen);
      for (const account of ["main", "work"]) {
        yield* modifyAccount({ account, service: app }, (record) =>
          Option.some({ ...record, status: "needs_sign_in" as const })
        );
      }
      const ready = yield* webCanSignInLive.handler({ service: site });
      assert.deepEqual(ready.apps, [{ account: "work", website: "work" }]);
      yield* webSignInLive.handler({ ...web, again: true });
      const refused = yield* Effect.flip(
        webSignInLive.handler({ ...chosen, app_account: "main" })
      );
      assert.equal(refused._tag, "SignInFailed");
      assert.deepEqual(starts, [
        { account: "work", site, origin: other },
        { account: "work", site, again: true },
      ]);
    })
  );
});

test("a site's own default remains implicit when only another home names a provider", async () => {
  await exercise(
    ({ starts }) =>
      Effect.gen(function* own() {
        const ready = yield* webCanSignInLive.handler({ service: site });
        assert.equal(ready.default_home, first);
        assert.deepEqual(ready.homes, [other]);
        yield* webSignInLive.handler({ service: site, app_account: "main" });
        yield* webSignInLive.handler(chosen);
        const refused = yield* Effect.flip(
          webSignInLive.handler({ ...chosen, origin: first })
        );
        assert.equal(refused._tag, "SignInFailed");
        assert.deepEqual(starts, [
          { account: "main", site },
          { account: "work", site, origin: other },
        ]);
      }),
    false,
    true
  );
});

test("a link that needs an app choice ends its attempt with the page's refusal", async () => {
  await exercise(({ starts }) =>
    Effect.gen(function* trackedLink() {
      const { attempt, url } = yield* signInLive.handler(web);
      const query = Object.fromEntries(new URL(url).searchParams);
      const changed = yield* startPageLive.handler({
        headers: {},
        query_params: { ...query, account: "another" },
      });
      assert.equal(changed.status_code, 400);
      yield* expectWaiting(attempt, site);
      const page = yield* startPageLive.handler({
        headers: {},
        query_params: query,
      });
      assert.equal(page.status_code, 400);
      assert.match(page.body, /choose the app account/iu);
      yield* expectEnded(attempt, site, { key: "web-sign-in.choose-app" });
      assert.ok(Option.isNone(yield* storedAccount(web)));
      assert.deepEqual(starts, []);
    })
  );
});

test("a website link cannot pair by name and can reopen an existing pairing after an app rename", async () => {
  await exercise(({ starts }) =>
    Effect.gen(function* link() {
      const press = () =>
        startPageLive.handler({
          ...POSTED,
          query_params: { ...web, app_account: "work" },
        });
      const refused = yield* press();
      assert.equal(refused.status_code, 400);
      assert.match(refused.body, /choose the app account/iu);
      const page = yield* startPageLive.handler({
        headers: {},
        query_params: web,
      });
      assert.match(page.body, /choose the app account/iu);
      assert.ok(Option.isNone(yield* storedAccount(web)));
      assert.deepEqual(starts, []);
      yield* webSignInLive.handler(chosen);
      yield* renamedBefore(app, "work", "office");
      yield* saveApp("work");
      const reopened = yield* press();
      assert.equal(reopened.status_code, 200);
      assert.match(reopened.body, /Finish signing in/u);
      assert.deepEqual(starts, [
        { site, account: "work", origin: other },
        { site, account: "work" },
      ]);
      assert.deepEqual(
        (yield* webCanSignInLive.handler({ service: site })).apps,
        [
          { account: "main" },
          { account: "office", website: "work" },
          { account: "work" },
        ]
      );
    })
  );
});

test("a new paired website needs an explicit app choice on the console route too", async () => {
  await exercise(({ starts }) =>
    Effect.gen(function* noChoice() {
      for (const input of [web, { service: site }]) {
        const refused = yield* Effect.exit(webSignInLive.handler(input));
        assert.ok(Exit.isFailure(refused));
        assert.match(String(refused.cause), /choose the app account/iu);
      }
      assert.deepEqual(starts, []);
      assert.ok(Option.isNone(yield* storedAccount(web)));
    })
  );
});

for (const lagging of [true, false]) {
  test(`an interrupted reconnect restores the paired website when Connect's check is ${lagging ? "behind" : "current"}`, async () => {
    await exercise(({ finish, timeout }) =>
      Effect.gen(function* interrupted() {
        const checked = "2026-01-02T00:00:00Z";
        const latest = lagging ? "2026-01-03T00:00:00Z" : checked;
        yield* webSignInLive.handler(chosen);
        yield* webContinueLive.handler(web);
        yield* placeSession;
        finish(checked);
        yield* read();
        const retry = yield* webSignInLive.handler({ ...web, again: true });
        yield* applyWebState({
          site,
          account: "work",
          state: "signing_in",
          checked_at: latest,
        });
        // A read started before the tab opened cannot end the wait.
        yield* applyWebState({
          site,
          account: "work",
          state: "connected",
          checked_at: latest,
        });
        yield* expectWaiting(retry.attempt, site);
        assert.equal(
          (yield* getAccountLive.handler(work)).web_accounts,
          undefined
        );
        timeout("tab-2", latest);
        yield* read();
        yield* expectEnded(retry.attempt, site, {
          key: "web-accounts.reason.sign-in-incomplete",
        });
        assert.deepEqual((yield* getAccountLive.handler(work)).web_accounts, {
          shop: "work",
        });
        assert.equal((yield* getAccountLive.handler(web)).status, "connected");
      })
    );
  });
}

for (const replaced of [false, true]) {
  test(`a keeper restart before the result was read releases the paired website ${replaced ? "after a second failed start" : "without another start"}`, async () => {
    await exercise(({ finish, report }) =>
      Effect.gen(function* restarted() {
        const checked_at = "2026-01-02T00:00:00Z";
        yield* webSignInLive.handler(chosen);
        yield* webContinueLive.handler(web);
        yield* placeSession;
        finish(checked_at);
        yield* read();
        const retry = yield* webSignInLive.handler({ ...web, again: true });
        const idle = {
          site,
          account: "work",
          state: "connected" as const,
          checked_at,
          active_sign_in: null,
        };
        // A delayed answer to a read from before the wait cannot release it.
        yield* applyWebState(idle);
        yield* expectWaiting(retry.attempt, site);
        assert.equal(
          (yield* getAccountLive.handler(work)).web_accounts,
          undefined
        );
        report({ ...idle, active_sign_in: "tab-2" });
        yield* read();
        yield* expectWaiting(retry.attempt, site);
        report(
          replaced
            ? {
                ...idle,
                sign_ins: [
                  {
                    id: "newer",
                    state: "needs_person",
                    why: "sign_in_unavailable",
                  },
                ],
              }
            : idle
        );
        yield* read();
        yield* expectEnded(retry.attempt, site, {
          key: "web-accounts.reason.sign-in-incomplete",
        });
        assert.deepEqual((yield* getAccountLive.handler(work)).web_accounts, {
          shop: "work",
        });
      })
    );
  });
}

test("a reconnect interrupted under the previous keeper needs attention until the session is checked", async () => {
  await exercise(({ finish, report }) =>
    Effect.gen(function* upgrade() {
      const checked_at = "2026-01-02T00:00:00Z";
      yield* webSignInLive.handler(chosen);
      yield* webContinueLive.handler(web);
      yield* placeSession;
      finish(checked_at);
      yield* read();
      const before = pendingBeforeRead([
        Option.getOrThrow(yield* storedAccount(web)),
      ]);
      const retry = yield* webSignInLive.handler({ ...web, again: true });
      const interrupted = {
        site,
        account: "work",
        state: "signing_in" as const,
        checked_at,
        active_sign_in: null,
      };
      // Neither a delayed list nor a live sign-in can retire this wait.
      yield* applyWebState(interrupted, before);
      report({ ...interrupted, active_sign_in: "tab-2" });
      yield* read();
      yield* expectWaiting(retry.attempt, site);
      assert.equal((yield* getAccountLive.handler(web)).status, "connected");
      report({ ...interrupted, checked_at: "2026-01-01T00:00:00Z" });
      yield* read();
      yield* expectWaiting(retry.attempt, site);
      report(interrupted);
      yield* read();
      assert.equal(
        (yield* getAccountLive.handler(web)).status,
        "needs_sign_in"
      );
      yield* expectEnded(retry.attempt, site, {
        key: "web-accounts.reason.sign-in-incomplete",
      });
      assert.equal(
        (yield* getAccountLive.handler(work)).web_accounts,
        undefined
      );
      report({
        ...interrupted,
        state: "connected",
        checked_at: "2026-01-03T00:00:00Z",
      });
      yield* read();
      assert.deepEqual((yield* getAccountLive.handler(work)).web_accounts, {
        shop: "work",
      });
      report(interrupted);
      yield* read();
      assert.equal((yield* getAccountLive.handler(web)).status, "connected");
    })
  );
});
