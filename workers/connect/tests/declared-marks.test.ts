// What a declared copy is written from, and what closes a suite: only an account whose sign-in or
// key began on connect's page writes a copy, a fixed name included whichever account is the
// default; a delivery the person allowed counts as begun there only for exactly what they allowed;
// a worker refused into a declared suite is told which declaration closed it, and the status lists
// it there; a copy moved twice remembers both old names; a name changed only in case is not a
// move; and a key linked by reference meets the declaration's shape and kind.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Redacted, Schema } from "effect";
import {
  call,
  CallFailed,
  CurrentInvocation,
  implement,
  serve,
} from "iii-effect";
import { stateGet, stateList } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { findAccount, services, signsInAt } from "../src/accounts.ts";
import {
  configurationGet,
  configurationList,
  workersList,
} from "../src/callees.ts";
import { registerService } from "../src/contracts.ts";
import type { DeclaredEntry, OAuthService, Service } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { copyPasted, syncDeclared } from "../src/declared-copies.ts";
import { allowCovers, copies, grantOf } from "../src/declared-copy-records.ts";
import { put } from "../src/declared-copy-writes.ts";
import { takeOverDeliveries } from "../src/declared-deliveries.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { BegunOnPage } from "../src/declared-gate.ts";
import { declaredStatusLive, registerDeclared } from "../src/declared.ts";
import { deliverPageLive } from "../src/deliver-page.ts";
import { confirmDelivery, deliverAll, deliveryStates } from "../src/deliver.ts";
import { deliveries } from "../src/delivery-records.ts";
import type { AllowedDelivery } from "../src/delivery-records.ts";
import { fingerprintOf } from "../src/delivery-secrets.ts";
import {
  checkAccountsLive,
  listAccountsLive,
  removeAccountLive,
  setDefaultAccountLive,
} from "../src/functions.ts";
import { bindKey } from "../src/key-bindings-store.ts";
import { destinationsOf } from "../src/key-bindings.ts";
import { linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { linkPageLive, startPageLive } from "../src/routes.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { TokenStoreFailed } from "../src/token-store-failed.ts";
import { tokenName, TokenStore } from "../src/token-store.ts";
import { declaredAccountLine } from "../ui/src/declared.ts";
import { needsAttention } from "../ui/src/look.ts";
import { statusFrom } from "../ui/src/one-flow/account-status.ts";
import { suitesOf } from "../ui/src/suites.ts";
import { connect, inScope, makeWorld, open, POSTED } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const base = provider.service.api.base_url;

const slack: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  id: "slack",
  name: "Slack",
};
const slackFiles: OAuthService = {
  ...slack,
  id: "slack-files",
  name: "Slack files",
  suite: { id: "slack", name: "Slack" },
};

const notes: Service = {
  api: { base_url: base },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://notes.example.com/keys" } },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};

const readOf = (...entries: readonly unknown[]): Declarations => ({
  entries: judge(entries, true),
  file: "read",
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});

const nothing = (): Declarations => ({
  entries: [],
  file: "unset",
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});

const running = serve(
  implement(workersList, () =>
    Effect.succeed({
      workers: ["notes-worker", "slack"].map((name) => ({
        name,
        status: "connected",
      })),
    })
  ),
  implement(configurationList, () => Effect.succeed({ configurations: [] })),
  implement(configurationGet, ({ id }) => Effect.succeed({ id, value: null }))
);

const under =
  (declarations: Declarations) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(Declared, declarations),
      Effect.provide(running)
    );

const world = () => {
  const made = makeWorld({ deliver_to: { slack: ["slack", "github"] } });
  const opened = open(made);
  onTestFinished(opened.close);
  return { made, run: opened.run };
};

const as =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::services::register",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

const operatorApp = operatorClients.set("slack", {
  client_id: "slack-app",
  signs_in_at: signsInAt(slack.auth),
});

/** A sign-in begun on connect's page, as an attempt's link and sign-in-here begin one. */
const signInOnPage = (account: string) =>
  Effect.gen(function* onPage() {
    const signIns = yield* SignIns;
    const started = yield* signIns
      .start(slack, account, [], undefined, true)
      .pipe(Effect.provideService(BegunOnPage, true));
    return yield* signIns.finish(provider.consent(started.url));
  });

const accessOf = (made: ReturnType<typeof makeWorld>, account: string) =>
  /"access_token":"(?<token>[^"]+)"/u.exec(
    made.secrets.get(tokenName("slack", account)) ?? ""
  )?.groups?.token;

/** What a refusal said: its phrase and the arguments it carried. */
const Refusal = Schema.Struct({
  _tag: Schema.String,
  reason: Schema.String,
  said: Schema.Struct({
    args: Schema.Record(Schema.String, Schema.String),
    id: Schema.String,
  }),
});

const failureOf = (exit: Exit.Exit<unknown, unknown>) => {
  assert.ok(Exit.isFailure(exit), "refused");
  const found = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(found?._tag === "Fail");
  return Schema.decodeUnknownSync(Refusal)(found.error);
};

test("a fixed-name copy holds the default account's credential only while that account began on the page", async () => {
  provider.person = { email: "kai@example.com", id: "u-kai" };
  const { made, run } = world();
  const entry = readOf({
    description: slack,
    owner: "slack",
    store_as: { readers: ["slack"], secret: "SLACK_TEAM_COPY" },
  });
  const exit = await run(
    Effect.gen(function* fixed() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInOnPage("work");
      provider.person = { email: "kai.home@example.com", id: "u-kai-home" };
      yield* signInOnPage("home");
      // home's credential, as if it had been signed in somewhere else: no mark.
      made.changeAccount("slack", "home", (stored) => {
        const { begun_on_page: _mark, ...rest } = stored;
        return rest;
      });
      const before = made.secrets.get("SLACK_TEAM_COPY");
      yield* setDefaultAccountLive.handler({
        account: "home",
        service: "slack",
      });
      yield* syncDeclared();
      const afterUnmarked = made.secrets.get("SLACK_TEAM_COPY");
      const listed = yield* listServicesLive.handler({});
      const { accounts } = yield* listAccountsLive.handler({});
      // Back to work, which began on the page: its credential, as before.
      yield* setDefaultAccountLive.handler({
        account: "work",
        service: "slack",
      });
      yield* syncDeclared();
      return { accounts, afterUnmarked, before, listed };
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { accounts, afterUnmarked, before, listed } = exit.value;
  assert.equal(before, accessOf(made, "work"));
  // The default moved to an account that did not begin on the page: the copy is not its.
  assert.notEqual(afterUnmarked, accessOf(made, "home"));
  assert.equal(afterUnmarked, before);
  const shown = listed.services.find(({ id }) => id === "slack");
  assert.deepEqual(shown?.declared?.sign_in_again_accounts, ["home"]);
  // The page: home is not in use, says to sign it in again here, and offers that on its row.
  const suite = suitesOf(listed.services, accounts).find(
    ({ id }) => id === "slack"
  );
  assert.ok(suite);
  const home = suite.accounts.find(({ account }) => account === "home");
  assert.ok(home);
  assert.equal(home.signInAgain, true);
  assert.deepEqual(statusFrom(suite, home), {
    fix: { does: "sign-in" },
    state: "needs_sign_in",
  });
  assert.equal(
    declaredAccountLine(suite, home),
    "This Slack account was connected somewhere other than this page. Sign it in again here before it can be used."
  );
  assert.equal(needsAttention(suite), true);
  assert.equal(made.secrets.get("SLACK_TEAM_COPY"), accessOf(made, "work"));
});

/** Before the id was declared: the slack worker's proposal, an account, and the person's Allow. */
const allowedFirst = Effect.gen(function* allowed() {
  yield* operatorApp;
  const proposed: OAuthService = {
    ...slack,
    deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
  };
  yield* registerServiceLive.handler(proposed).pipe(as("slack"));
  yield* connect(provider, "work", proposed);
  const refused = yield* confirmDelivery(
    proposed,
    {
      account: "work",
      secret: "SLACK_WORK_USER_TOKEN",
      suite: "slack",
      worker: "slack",
    },
    []
  );
  assert.ok(Option.isNone(refused), Option.getOrUndefined(refused));
});

test("a previous delivery cannot authorize a deliver_on_allow copy", async () => {
  provider.person = { email: "before@example.com", id: "before" };
  const { made, run } = world();
  const first = await run(allowedFirst.pipe(under(nothing())));
  assert.ok(Exit.isSuccess(first), String(first));
  assert.ok(made.secrets.has("SLACK_WORK_USER_TOKEN"));
  const entry = readOf({
    description: slack,
    owner: "slack",
    deliver_on_allow: { reader: "slack", secret: "SLACK_{ACCOUNT}_USER_TOKEN" },
  });
  const after = await run(
    Effect.gen(function* declared() {
      yield* registerDeclared;
      assert.deepEqual(yield* deliveries.list, []);
      assert.deepEqual(yield* copies.list, []);
      assert.equal(made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(after), String(after));
});

test("a delivery the person allowed is handed to a declaration that grants no more, its allow kept on that copy alone, never on the account", async () => {
  provider.person = { email: "lu@example.com", id: "u-lu" };
  const { made, run } = world();
  const first = await run(allowedFirst.pipe(under(nothing())));
  assert.ok(Exit.isSuccess(first), String(first));
  const unmarked = made.records("connect.accounts");
  // Declared for nobody but connect: fewer readers than the person allowed.
  const exit = await run(
    Effect.gen(function* declared() {
      yield* registerDeclared;
      yield* syncDeclared();
      return yield* copies.list;
    }).pipe(
      under(
        readOf({
          description: slack,
          owner: "slack",
          store_as: { readers: [], secret: "SLACK_{ACCOUNT}_USER_TOKEN" },
        })
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.doesNotMatch(JSON.stringify(unmarked), /begun_on_page/u);
  assert.doesNotMatch(
    JSON.stringify(made.records("connect.accounts")),
    /begun_on_page/u
  );
  assert.deepEqual(
    exit.value.map(({ allowed, readers, secret }) => ({
      allowed:
        allowed === undefined ? undefined : [allowed.secret, allowed.reader],
      readers,
      secret,
    })),
    [
      {
        allowed: ["SLACK_WORK_USER_TOKEN", "slack"],
        readers: [],
        secret: "SLACK_WORK_USER_TOKEN",
      },
    ]
  );
  // Written again with only the readers declared.
  assert.deepEqual(made.readersOf.get("SLACK_WORK_USER_TOKEN"), []);
  assert.equal(
    made.secrets.get("SLACK_WORK_USER_TOKEN"),
    accessOf(made, "work")
  );
});

test("a worker refused into a declared suite is told which declaration closed it, and the status lists it there", async () => {
  const { run } = world();
  const entry = readOf({ description: slack, owner: "slack" });
  const exit = await run(
    Effect.gen(function* closed() {
      yield* operatorApp;
      yield* registerDeclared;
      const refused = yield* Effect.exit(
        registerServiceLive.handler(slackFiles).pipe(as("files-worker"))
      );
      return { refused, status: yield* declaredStatusLive.handler({}) };
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const why = failureOf(exit.value.refused);
  assert.equal(why._tag, "ServiceRejected");
  assert.deepEqual(why.said, {
    args: { service: "slack-files", service2: "slack" },
    id: "services.declared-suite",
  });
  // Said by the names they are registered under: the declaration's resolves to its own, while
  // the refused service, registered nowhere, is "a service".
  assert.equal(
    why.reason,
    "a service would join a sign-in whoever runs the engine declared for Slack: only the declaration adds services to it."
  );
  assert.deepEqual(exit.value.status.services[0]?.suite_refused, [
    "slack-files",
  ]);
});

const notesAs = (secret: string, value?: DeclaredEntry["value"]) => {
  const entry = {
    description: notes,
    owner: "notes-worker",
    store_as: { readers: ["notes-worker"], secret },
  };
  return value === undefined ? entry : { ...entry, value };
};

test("a copy moved twice while neither old name can be deleted remembers both, and deletes both later", async () => {
  provider.keys.set("k-max", { email: "max@example.com", id: "u-max" });
  const { made, run } = world();
  const start = async (entry: Declarations) =>
    await run(
      Effect.gen(function* started() {
        yield* registerDeclared;
        return yield* declaredStatusLive.handler({});
      }).pipe(under(entry))
    );
  await run(
    Effect.gen(function* firstStart() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ key: "k-max", service: "notes" });
    }).pipe(under(readOf(notesAs("NOTES_A_COPY"))))
  );
  made.refuseRemoves.add("NOTES_A_COPY");
  made.refuseRemoves.add("NOTES_B_COPY");
  await start(readOf(notesAs("NOTES_B_COPY")));
  const twice = await start(readOf(notesAs("NOTES_C_COPY")));
  assert.ok(Exit.isSuccess(twice), String(twice));
  assert.equal(twice.value.services[0]?.leftover_copies, 2);
  made.refuseRemoves.clear();
  const later = await run(
    syncDeclared().pipe(under(readOf(notesAs("NOTES_C_COPY"))))
  );
  assert.ok(Exit.isSuccess(later), String(later));
  assert.equal(made.secrets.has("NOTES_A_COPY"), false);
  assert.equal(made.secrets.has("NOTES_B_COPY"), false);
  assert.equal(made.secrets.get("NOTES_C_COPY"), "k-max");
});

test("a copy's name changed only in case is the same name: kept where it is, nothing deleted", async () => {
  provider.keys.set("k-ned", { email: "ned@example.com", id: "u-ned" });
  const { made, run } = world();
  await run(
    Effect.gen(function* firstStart() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ key: "k-ned", service: "notes" });
    }).pipe(under(readOf(notesAs("NOTES_NED_COPY"))))
  );
  const renamed = await run(
    Effect.gen(function* recased() {
      yield* registerDeclared;
      return yield* declaredStatusLive.handler({});
    }).pipe(under(readOf(notesAs("Notes_Ned_Copy"))))
  );
  assert.ok(Exit.isSuccess(renamed), String(renamed));
  assert.equal(made.secrets.get("NOTES_NED_COPY"), "k-ned");
  assert.equal(made.secrets.has("Notes_Ned_Copy"), false);
  assert.equal(renamed.value.services[0]?.leftover_copies, undefined);
});

test("a key whose prefix is wrong is refused, though the rest of it is what the declaration allows", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* pasted() {
      yield* registerDeclared;
      return yield* Effect.exit(
        linkNewKeyLive.handler({ key: "xx-abc123", service: "notes" })
      );
    }).pipe(
      under(
        readOf(
          notesAs("NOTES_SHAPED_COPY", {
            characters: "alphanumeric",
            prefix: "nk-",
          })
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const why = failureOf(exit.value);
  assert.deepEqual(why.said, {
    args: { service: "notes" },
    id: "declared.not-shaped",
  });
  assert.equal(made.secrets.has("NOTES_SHAPED_COPY"), false);
});

const joinNetwork = {
  description: {
    api: { base_url: "https://login.example.com" },
    auth: { in: "header", name: "authorization", type: "api_key" },
    connecting: { key_from: { url: "https://login.example.com/keys" } },
    id: "network-join",
    name: "Network join",
  } satisfies Service,
  kind: "one_time",
  owner: "connect",
  store_as: { readers: [], secret: "NETWORK_JOIN_KEY_COPY" },
};

test("a key linked by reference meets the declaration: never a key given once, never one of another shape", async () => {
  const { made, run } = world();
  made.secrets.set("SOMEONES_JOIN_KEY", "join-key-abc");
  made.secrets.set("SOMEONES_NOTES_KEY", "xx-abc123");
  const exit = await run(
    Effect.gen(function* linked() {
      yield* registerDeclared;
      const once = yield* Effect.exit(
        linkKeyLive.handler({
          account: "work",
          secret: "secret://SOMEONES_JOIN_KEY",
          service: "network-join",
        })
      );
      const otherKey = yield* Effect.exit(
        linkKeyLive.handler({
          account: "work",
          secret: "secret://SOMEONES_NOTES_KEY",
          service: "notes",
        })
      );
      return { once, otherKey };
    }).pipe(
      under(
        readOf(
          joinNetwork,
          notesAs("NOTES_LINKED_COPY", {
            characters: "alphanumeric",
            prefix: "nk-",
          })
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(failureOf(exit.value.once).said, {
    args: { service: "network-join" },
    id: "declared.one-time-link",
  });
  assert.deepEqual(failureOf(exit.value.otherKey).said, {
    args: { service: "notes" },
    id: "declared.not-shaped",
  });
  assert.equal(made.secrets.has("NETWORK_JOIN_KEY_COPY"), false);
  assert.equal(made.secrets.has("NOTES_LINKED_COPY"), false);
});

/** Before the id was declared: a proposal of `deliver`, an account, and the person's Allow of it. */
const allowedAs = (
  deliver: { readonly secret: string; readonly worker: string },
  shown: string
) =>
  Effect.gen(function* allowed() {
    yield* operatorApp;
    const proposed: OAuthService = { ...slack, deliver };
    yield* registerServiceLive.handler(proposed).pipe(as("slack"));
    yield* connect(provider, "work", proposed);
    const refused = yield* confirmDelivery(
      proposed,
      {
        account: "work",
        secret: shown,
        suite: "slack",
        worker: deliver.worker,
      },
      []
    );
    assert.ok(Option.isNone(refused), Option.getOrUndefined(refused));
  });

test("a delivery is not handed over when the copy would grant more than the person allowed: another reader, another account", async () => {
  provider.person = { email: "mo@example.com", id: "u-mo" };
  const reader = world();
  const toGithub = await reader.run(
    allowedAs(
      { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "github" },
      "SLACK_WORK_USER_TOKEN"
    ).pipe(Effect.andThen(registerDeclared), under(nothing()))
  );
  assert.ok(Exit.isSuccess(toGithub), String(toGithub));
  const declaredForSlack = readOf({
    description: {
      ...slack,
      deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
    },
    owner: "slack",
  });
  const another = await reader.run(
    Effect.gen(function* declared() {
      yield* registerDeclared;
      return yield* declaredStatusLive.handler({});
    }).pipe(under(declaredForSlack))
  );
  assert.ok(Exit.isSuccess(another), String(another));
  assert.equal(another.value.services[0]?.reason, "delivery_elsewhere");
  // The fixed name is the copy of home's credential: the person allowed work's.
  const account = world();
  const forWork = await account.run(
    allowedAs(
      { secret: "SLACK_TEAM_TOKEN", worker: "slack" },
      "SLACK_TEAM_TOKEN"
    ).pipe(under(nothing()))
  );
  assert.ok(Exit.isSuccess(forWork), String(forWork));
  const forHome = await account.run(
    Effect.gen(function* declared() {
      yield* registerDeclared;
      return yield* declaredStatusLive.handler({});
    }).pipe(
      under(
        readOf({
          description: {
            ...slack,
            deliver: {
              account: "home",
              secret: "SLACK_TEAM_TOKEN",
              worker: "slack",
            },
          },
          owner: "slack",
        })
      )
    )
  );
  assert.ok(Exit.isSuccess(forHome), String(forHome));
  assert.equal(forHome.value.services[0]?.reason, "delivery_elsewhere");
  assert.match(
    JSON.stringify(account.made.records("connect.accounts")),
    /^(?!.*begun_on_page).*$/u
  );
});

test("an allow dies with its account: an account made again under the name takes the delivery back and hands nothing over", async () => {
  provider.person = { email: "ola@example.com", id: "u-ola" };
  const { made, run } = world();
  const first = await run(
    Effect.gen(function* remade() {
      yield* allowedAs(
        { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
        "SLACK_WORK_USER_TOKEN"
      );
      made.changeAccount("slack", "work", () => {});
      yield* connect(provider, "work", slack);
    }).pipe(under(nothing()))
  );
  assert.ok(Exit.isSuccess(first), String(first));
  const exit = await run(
    Effect.gen(function* declared() {
      yield* registerDeclared;
      yield* deliverAll();
      return {
        copied: yield* copies.list,
        delivered: yield* deliveries.list,
      };
    }).pipe(
      under(
        readOf({
          description: {
            ...slack,
            deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
          },
          owner: "slack",
        })
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.delivered, []);
  assert.deepEqual(exit.value.copied, []);
  assert.equal(made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
});

test("an old name left by a move is not deleted while the file does not read, and is once it does", async () => {
  provider.keys.set("k-una", { email: "una@example.com", id: "u-una" });
  const { made, run } = world();
  await run(
    Effect.gen(function* firstStart() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ key: "k-una", service: "notes" });
    }).pipe(under(readOf(notesAs("NOTES_UNA_OLD"))))
  );
  made.refuseRemoves.add("NOTES_UNA_OLD");
  await run(registerDeclared.pipe(under(readOf(notesAs("NOTES_UNA_NEW")))));
  made.refuseRemoves.clear();
  const broken = await run(
    Effect.gen(function* unread() {
      yield* registerDeclared;
      yield* syncDeclared();
    }).pipe(
      under({
        entries: [],
        file: "unreadable",
        loopback: true,
        outcomes: new Map(),
        suiteRefused: new Map(),
        workerRefused: new Set(),
      })
    )
  );
  assert.ok(Exit.isSuccess(broken), String(broken));
  assert.equal(made.secrets.get("NOTES_UNA_OLD"), "k-una");
  const read = await run(
    syncDeclared().pipe(under(readOf(notesAs("NOTES_UNA_NEW"))))
  );
  assert.ok(Exit.isSuccess(read), String(read));
  assert.equal(made.secrets.has("NOTES_UNA_OLD"), false);
});

/** A start from a form posted with connect's own Origin, as any device that reaches it can send. */
const bareStart = startPageLive.handler({
  ...POSTED,
  query_params: { account: "mal", service: "slack" },
});

test("a suite is closed before connect registers the file, while it does not read, on a copy alone, and when connect cannot read what it keeps", async () => {
  const entry = { description: slack, owner: "slack" };
  // Before registration: the file names it, and that is enough.
  const early = world();
  const before = await early.run(
    Effect.gen(function* notYet() {
      yield* operatorApp;
      yield* services.set(slack.id, slack);
      return yield* bareStart;
    }).pipe(under(readOf(entry)))
  );
  // A declaration remembered from an earlier start, the file unreadable now.
  const held = world();
  await held.run(
    Effect.gen(function* declared() {
      yield* operatorApp;
      yield* registerDeclared;
    }).pipe(under(readOf(entry)))
  );
  const unread = await held.run(
    bareStart.pipe(
      under({
        entries: [],
        file: "unreadable",
        loopback: true,
        outcomes: new Map(),
        suiteRefused: new Map(),
        workerRefused: new Set(),
      })
    )
  );
  // Nothing declared, nothing remembered, but a copy connect keeps for the suite.
  const kept = world();
  const copyOnly = await kept.run(
    Effect.gen(function* copyAlone() {
      yield* operatorApp;
      yield* services.set(slack.id, slack);
      yield* copies.set("slack:work", {
        account: "work",
        at: "2026-12-19T12:00:00.000Z",
        key: "slack:work",
        readers: ["slack"],
        secret: "SLACK_WORK_USER_TOKEN",
        service: "slack",
        written: "0",
      });
      return yield* bareStart;
    }).pipe(under(nothing()))
  );
  // What connect keeps cannot be read: closed.
  const failing = makeWorld({}, ({ functionId, payload }, proceed) =>
    inScope("connect.declared-copies")(payload) && functionId === stateList.id
      ? Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId,
            message: "timed out",
          })
        )
      : proceed
  );
  const blind = open(failing);
  onTestFinished(blind.close);
  const unknown = await blind.run(
    Effect.gen(function* cannotRead() {
      yield* operatorApp;
      yield* services.set(slack.id, slack);
      return yield* bareStart;
    }).pipe(under(nothing()))
  );
  for (const [name, exit] of Object.entries({
    before,
    copyOnly,
    unknown,
    unread,
  })) {
    assert.ok(Exit.isSuccess(exit), `${name}: ${String(exit)}`);
    assert.equal(exit.value.status_code, 403, name);
  }
});

test("a sign-in that did not begin on the page writes no copy, even when it reaches the copy's write", async () => {
  provider.person = { email: "pat@example.com", id: "u-pat" };
  const { run } = world();
  const exit = await run(
    Effect.gen(function* unmarked() {
      yield* operatorApp;
      yield* registerDeclared;
      const { record } = yield* signInOnPage("work");
      const { begun_on_page: _mark, ...withoutMark } = record;
      return yield* copyPasted(slack, withoutMark, undefined);
    }).pipe(
      under(
        readOf({
          description: slack,
          owner: "slack",
          store_as: { readers: ["slack"], secret: "SLACK_{ACCOUNT}_PAT_COPY" },
        })
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value, "not_begun_on_page");
});

test("a delivery handed over keeps no allow for an account made under its name since the Allow page saw it", async () => {
  provider.person = { email: "rae@example.com", id: "u-rae" };
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* raced() {
      yield* operatorApp;
      yield* connect(provider, "work", slack);
      // As if the account were made again between the delivery's check and its hand-over.
      const delivery: AllowedDelivery = {
        account: "work",
        account_id: "not-this-account",
        bindings: [],
        confirmed_at: "2026-12-19T12:00:00.000Z",
        key: "slack:work",
        secret: "SLACK_WORK_USER_TOKEN",
        service: "slack",
        suite: "slack",
        worker: "slack",
        written: "0",
      };
      yield* deliveries.set(delivery.key, delivery);
      yield* takeOverDeliveries(
        "slack",
        { readers: ["slack"], secret: "SLACK_{ACCOUNT}_USER_TOKEN" },
        [delivery]
      );
    }).pipe(under(nothing()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const kept = await run(copies.list);
  assert.ok(Exit.isSuccess(kept), String(kept));
  assert.deepEqual(
    kept.value.map(({ allowed }) => allowed),
    [undefined]
  );
  assert.doesNotMatch(
    JSON.stringify(made.records("connect.accounts")),
    /begun_on_page/u
  );
});

test("connect failing to read what closes a suite fails a registration as one the kit tries again, never as a refusal", async () => {
  const failing = makeWorld({}, ({ functionId, payload }, proceed) =>
    inScope("connect.declared-copies")(payload) && functionId === stateList.id
      ? Effect.fail(
          new CallFailed({ code: "TIMEOUT", functionId, message: "timed out" })
        )
      : proceed
  );
  const opened = open(failing);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* unrelated() {
      const direct = yield* Effect.exit(
        registerServiceLive.handler(notes).pipe(as("notes-worker"))
      );
      const called = yield* Effect.exit(call(registerService, notes));
      return { called, direct };
    }).pipe(under(nothing()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { called, direct } = exit.value;
  // A defect, not ServiceRejected: what reaches the caller is CallFailed, the one failure a
  // kit's registration retries.
  assert.ok(Exit.isFailure(direct));
  const died = direct.cause.reasons.find((reason) => reason._tag === "Die");
  assert.ok(died?._tag === "Die");
  assert.match(
    String(died.defect),
    /could not read which suites a declaration closes/u
  );
  assert.ok(Exit.isFailure(called));
  const found = called.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(found?._tag === "Fail");
  assert.equal(found.error._tag, "CallFailed");
});

test("an old name a move left is kept while its read fails, and deleted once it reads", async () => {
  provider.keys.set("k-eve", { email: "eve@example.com", id: "u-eve" });
  const { made, run } = world();
  await run(
    Effect.gen(function* firstStart() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ key: "k-eve", service: "notes" });
    }).pipe(under(readOf(notesAs("NOTES_EVE_OLD"))))
  );
  const moved = readOf(notesAs("NOTES_EVE_NEW"));
  made.refuseRemoves.add("NOTES_EVE_OLD");
  await run(registerDeclared.pipe(under(moved)));
  made.refuseRemoves.clear();
  made.refuseReads.add("NOTES_EVE_OLD");
  const unread = await run(
    Effect.gen(function* readFails() {
      yield* syncDeclared();
      return yield* declaredStatusLive.handler({});
    }).pipe(under(moved))
  );
  assert.ok(Exit.isSuccess(unread), String(unread));
  assert.equal(made.secrets.get("NOTES_EVE_OLD"), "k-eve");
  assert.equal(unread.value.services[0]?.leftover_copies, 1);
  made.refuseReads.clear();
  const later = await run(syncDeclared().pipe(under(moved)));
  assert.ok(Exit.isSuccess(later), String(later));
  assert.equal(made.secrets.has("NOTES_EVE_OLD"), false);
});

/** The token work holds now, given back to connect so it renews it from the same grant. */
const refreshWork = (made: ReturnType<typeof makeWorld>) =>
  Effect.gen(function* refreshed() {
    const record = yield* findAccount("slack", "work");
    yield* (yield* Credentials).token(
      slack,
      record,
      Redacted.make(accessOf(made, "work") ?? "")
    );
  });

const declaredAs = (owner: string, secret: string) =>
  readOf({
    description: slack,
    owner,
    store_as: { readers: [owner], secret },
  });

const TEAM = "SLACK_TEAM_COPY";
const chooseHome = setDefaultAccountLive.handler({
  account: "home",
  service: "slack",
});

const twoSignIns = Effect.gen(function* twoSignIns() {
  yield* operatorApp;
  yield* registerDeclared;
  provider.person = { email: "work@example.com", id: "u-work" };
  yield* signInOnPage("work");
  provider.person = { email: "home@example.com", id: "u-home" };
  yield* signInOnPage("home");
});

const expectActive = (name: string) =>
  Effect.gen(function* checkActive() {
    const { accounts } = yield* listAccountsLive.handler({});
    assert.deepEqual(
      accounts.filter((row) => row.default === true).map((row) => row.account),
      [name]
    );
    assert.deepEqual(
      accounts.filter((row) => row.delivers).map((row) => row.account),
      [name]
    );
    assert.ok(accounts.every((row) => row.delivery_pending === undefined));
  });

test("one copy follows the chosen account immediately and the other sign-in still renews", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* switchAccount() {
      yield* twoSignIns;
      const offered = yield* listServicesLive.handler({});
      const listed = offered.services.find((service) => service.id === "slack");
      assert.equal(listed?.takes, "sign_in");
      assert.equal(listed.declared?.one_copy, true);
      const first = accessOf(made, "work");
      assert.ok(first !== undefined);
      assert.equal(made.secrets.get(TEAM), first);
      yield* expectActive("work");
      yield* chooseHome;
      assert.equal(made.secrets.get(TEAM), accessOf(made, "home"));
      assert.notEqual(made.secrets.get(TEAM), first);
      yield* expectActive("home");
      yield* refreshWork(made);
      assert.notEqual(accessOf(made, "work"), first);
      assert.equal(made.secrets.get(TEAM), accessOf(made, "home"));
      assert.deepEqual(made.readersOf.get(TEAM), ["slack"]);
    }).pipe(under(declaredAs("slack", TEAM)))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a failed switch keeps the previous copy until the next check", async () => {
  const { made, run } = world();
  const entry = readOf({
    description: { ...slack, deliver: { secret: TEAM, worker: "slack" } },
    owner: "slack",
  });
  const exit = await run(
    Effect.gen(function* retrySwitch() {
      yield* twoSignIns;
      made.failNextWrite = true;
      yield* chooseHome;
      assert.equal(made.secrets.get(TEAM), accessOf(made, "work"));
      const { accounts } = yield* listAccountsLive.handler({});
      const home = accounts.find((row) => row.default === true);
      assert.equal(home?.account, "home");
      assert.equal(home?.delivery_pending, true);
      assert.ok(accounts.every((row) => row.delivers === undefined));
      yield* checkAccountsLive.handler({});
      assert.equal(made.secrets.get(TEAM), accessOf(made, "home"));
      yield* expectActive("home");
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a switch never replaces a value changed during the write", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* changedMeanwhile() {
      yield* twoSignIns;
      made.beforeWrite = (name) => {
        if (name === TEAM) {
          made.secrets.set(name, "kept-elsewhere");
        }
      };
      yield* chooseHome;
      made.beforeWrite = undefined;
      assert.equal(made.secrets.get(TEAM), "kept-elsewhere");
      yield* syncDeclared();
      assert.equal(made.secrets.get(TEAM), "kept-elsewhere");
      const { accounts } = yield* listAccountsLive.handler({});
      assert.ok(accounts.every((row) => row.delivers === undefined));
    }).pipe(under(declaredAs("slack", TEAM)))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

const remove = (account: string) =>
  removeAccountLive.handler({ account, service: "slack" });

test("removal promotes the oldest remaining account and withdraws the removed copy even when promotion fails", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* removeActive() {
      yield* twoSignIns;
      yield* chooseHome;
      provider.person = { email: "extra@example.com", id: "u-extra" };
      yield* signInOnPage("extra");
      made.changeAccount("slack", "work", (record) => ({
        ...record,
        connected_at: "2020-01-01T00:00:00.000Z",
      }));
      yield* remove("home");
      yield* expectActive("work");
      assert.equal(made.secrets.get(TEAM), accessOf(made, "work"));
      made.afterWrite = (name) => {
        if (name === tokenName("slack", "work")) {
          made.failNextWrite = true;
        }
      };
      yield* remove("work");
      made.afterWrite = undefined;
      assert.equal(made.secrets.has(TEAM), false);
      const { accounts } = yield* listAccountsLive.handler({});
      const promoted = accounts.find((row) => row.default === true);
      assert.equal(promoted?.account, "extra");
      assert.equal(promoted.delivery_pending, true);
      assert.ok(accounts.every((row) => row.delivers === undefined));
      yield* checkAccountsLive.handler({});
      yield* expectActive("extra");
      assert.equal(made.secrets.get(TEAM), accessOf(made, "extra"));
      yield* remove("extra");
      assert.equal(made.secrets.has(TEAM), false);
    }).pipe(under(declaredAs("slack", TEAM)))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("an explicitly named copy never follows the chosen default", async () => {
  const { made, run } = world();
  const entry = readOf({
    description: {
      ...slack,
      deliver: { account: "work", secret: TEAM, worker: "slack" },
    },
    owner: "slack",
  });
  const exit = await run(
    Effect.gen(function* explicitCopy() {
      yield* twoSignIns;
      assert.equal(made.secrets.get(TEAM), accessOf(made, "work"));
      assert.ok(made.secrets.has(TEAM));
      yield* chooseHome;
      yield* checkAccountsLive.handler({});
      const { accounts } = yield* listAccountsLive.handler({});
      assert.equal(
        accounts.find((row) => row.default === true)?.account,
        "home"
      );
      assert.ok(
        accounts.every((row) => !row.delivers && !row.delivery_pending)
      );
      assert.equal(made.secrets.get(TEAM), accessOf(made, "work"));
      const listed = yield* listServicesLive.handler({});
      assert.equal(
        listed.services.find((service) => service.id === "slack")?.declared
          ?.one_copy,
        undefined
      );
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("choosing a default leaves both per-account copies alone", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* perAccount() {
      yield* twoSignIns;
      const before = made.writes;
      yield* chooseHome;
      assert.equal(made.writes, before);
      const { accounts } = yield* listAccountsLive.handler({});
      for (const row of accounts) {
        assert.equal(row.delivers, undefined);
        assert.equal(row.delivery_pending, undefined);
        assert.equal(
          made.secrets.get(`SLACK_${row.account.toUpperCase()}_COPY`),
          accessOf(made, row.account)
        );
      }
    }).pipe(under(declaredAs("slack", "SLACK_{ACCOUNT}_COPY")))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

const LATER_FILES = [
  ["another name", declaredAs("slack", "SLACK_{ACCOUNT}_MOVED")],
  ["another reader", declaredAs("slack-two", "SLACK_{ACCOUNT}_USER_TOKEN")],
] as const;

for (const [what, changed] of LATER_FILES) {
  test(`a person's allow ends when a later file gives its copy ${what}: the copy where it was is taken back, and nothing comes back`, async () => {
    provider.person = { email: "vic@example.com", id: "u-vic" };
    const { made, run } = world();
    const first = await run(allowedFirst.pipe(under(nothing())));
    assert.ok(Exit.isSuccess(first), String(first));
    const allowed = declaredAs("slack", "SLACK_{ACCOUNT}_USER_TOKEN");
    // Handed over, and kept current from the same grant.
    const live = await run(
      Effect.gen(function* handed() {
        yield* registerDeclared;
        yield* refreshWork(made);
        yield* syncDeclared();
      }).pipe(under(allowed))
    );
    assert.ok(Exit.isSuccess(live), String(live));
    assert.equal(
      made.secrets.get("SLACK_WORK_USER_TOKEN"),
      accessOf(made, "work"),
      what
    );
    const ended = await run(
      Effect.gen(function* edited() {
        yield* registerDeclared;
        yield* refreshWork(made);
        yield* syncDeclared();
        return yield* copies.list;
      }).pipe(under(changed))
    );
    assert.ok(Exit.isSuccess(ended), String(ended));
    assert.equal(made.secrets.has("SLACK_WORK_MOVED"), false, what);
    // Not where the entry puts it, and its account may not write it anew: taken back, so the
    // worker the person allowed reads it no longer.
    assert.deepEqual(ended.value, [], what);
    assert.equal(made.secrets.has("SLACK_WORK_USER_TOKEN"), false, what);
    // The file as it was: the allow is gone, and nothing follows the token any more.
    const back = await run(
      Effect.gen(function* reverted() {
        yield* registerDeclared;
        yield* refreshWork(made);
        yield* syncDeclared();
      }).pipe(under(allowed))
    );
    assert.ok(Exit.isSuccess(back), String(back));
    assert.notEqual(
      made.secrets.get("SLACK_WORK_USER_TOKEN"),
      accessOf(made, "work"),
      what
    );
  });
}

test("a person's allow covers its copy only for that account, that credential, that name and that reader", () => {
  const allowed = {
    account_id: "acct-1",
    grant: grantOf({ grant_generation: "g-1" }),
    reader: "slack",
    secret: "SLACK_WORK_USER_TOKEN",
  };
  const record = { account_id: "acct-1", grant_generation: "g-1" };
  const covers = (
    changed: Partial<typeof record>,
    name = "SLACK_WORK_USER_TOKEN",
    readers: readonly string[] = ["slack"]
  ) => allowCovers(allowed, { ...record, ...changed }, name, readers);
  assert.equal(covers({}), true);
  assert.equal(covers({}, "SLACK_WORK_USER_TOKEN", []), true);
  assert.equal(covers({ account_id: "acct-2" }), false);
  assert.equal(covers({ grant_generation: "g-2" }), false);
  assert.equal(covers({}, "SLACK_WORK_OTHER"), false);
  assert.equal(covers({}, "SLACK_WORK_USER_TOKEN", ["other"]), false);
  assert.equal(
    allowCovers(undefined, record, "SLACK_WORK_USER_TOKEN", []),
    false
  );
});

const declaredDelivering = readOf({
  description: {
    ...slack,
    deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
  },
  owner: "slack",
});

/** The slack worker's proposal before anything declared it, and an account signed in off the page. */
const proposedFirst = Effect.gen(function* proposed() {
  yield* operatorApp;
  const offer: OAuthService = {
    ...slack,
    deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
  };
  yield* registerServiceLive.handler(offer).pipe(as("slack"));
  yield* connect(provider, "work", offer);
  return offer;
});

const SHOWN = {
  account: "work",
  secret: "SLACK_WORK_USER_TOKEN",
  suite: "slack",
  worker: "slack",
};

test("no new Allow is given for a declared id while its file does not read, nor while its entry is refused, so none is handed over", async () => {
  provider.person = { email: "wes@example.com", id: "u-wes" };
  // Declared once, then the file does not read.
  const unread = world();
  const offer = await unread.run(proposedFirst.pipe(under(nothing())));
  assert.ok(Exit.isSuccess(offer), String(offer));
  await unread.run(registerDeclared.pipe(under(declaredDelivering)));
  const whileUnread = await unread.run(
    Effect.gen(function* allowWhileUnread() {
      yield* registerDeclared;
      return {
        allowed: yield* confirmDelivery(offer.value, SHOWN, []),
        delivered: yield* deliveries.list,
      };
    }).pipe(
      under({
        entries: [],
        file: "unreadable",
        loopback: true,
        outcomes: new Map(),
        suiteRefused: new Map(),
        workerRefused: new Set(),
      })
    )
  );
  assert.ok(Exit.isSuccess(whileUnread), String(whileUnread));
  assert.ok(Option.isSome(whileUnread.value.allowed));
  assert.deepEqual(whileUnread.value.delivered, []);
  const readAgain = await unread.run(
    Effect.gen(function* fileReads() {
      yield* registerDeclared;
      yield* syncDeclared();
      return yield* copies.list;
    }).pipe(under(declaredDelivering))
  );
  assert.ok(Exit.isSuccess(readAgain), String(readAgain));
  assert.deepEqual(readAgain.value, []);
  assert.equal(unread.made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
  // The file names the id, but its entry is refused (a copy declared both ways).
  const refused = world();
  const offered = await refused.run(proposedFirst.pipe(under(nothing())));
  assert.ok(Exit.isSuccess(offered), String(offered));
  const whileRefused = await refused.run(
    Effect.gen(function* allowWhileRefused() {
      yield* registerDeclared;
      return yield* confirmDelivery(offered.value, SHOWN, []);
    }).pipe(
      under(
        readOf({
          description: offered.value,
          owner: "slack",
          store_as: { readers: [], secret: "SLACK_{ACCOUNT}_OTHER_COPY" },
        })
      )
    )
  );
  assert.ok(Exit.isSuccess(whileRefused), String(whileRefused));
  assert.ok(Option.isSome(whileRefused.value));
  assert.equal(refused.made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
});

test("a hand-over onto a copy record already there keeps its allow as it is, an ended one too, and grants one only with a record it makes", async () => {
  provider.person = { email: "xan@example.com", id: "u-xan" };
  const { run } = world();
  const first = await run(allowedFirst.pipe(under(nothing())));
  assert.ok(Exit.isSuccess(first), String(first));
  const exit = await run(
    Effect.gen(function* repeated() {
      const [delivery] = yield* deliveries.list;
      assert.ok(delivery);
      const handover = {
        readers: ["slack"],
        secret: "SLACK_{ACCOUNT}_USER_TOKEN",
      };
      // The first hand-over makes the record, and grants the allow; repeated, it keeps it.
      yield* takeOverDeliveries("slack", handover, [delivery]);
      yield* takeOverDeliveries("slack", handover, [delivery]);
      const made = yield* copies.list;
      // Its allow ended, as a credential replaced elsewhere ends it.
      const [record] = made;
      assert.ok(record);
      const { allowed: _ended, ...withoutAllow } = record;
      yield* copies.set(record.key, withoutAllow);
      // Repeated, as when the delivery's removal failed: the ended allow stays ended.
      yield* takeOverDeliveries("slack", handover, [delivery]);
      return { after: yield* copies.list, made };
    }).pipe(under(nothing()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.notEqual(exit.value.made[0]?.allowed, undefined);
  assert.equal(exit.value.after[0]?.allowed, undefined);
});

test("no new Allow is given for an id while connect cannot read whether a declaration took it", async () => {
  provider.person = { email: "yul@example.com", id: "u-yul" };
  // The worker's proposal and the account first; then the reads of what a declaration took fail.
  const blindNow = { on: false };
  const failing = makeWorld(
    { deliver_to: { slack: ["slack"] } },
    ({ functionId, payload }, proceed) =>
      blindNow.on &&
      inScope("connect.declared-owners")(payload) &&
      functionId === stateGet.id
        ? Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId,
              message: "timed out",
            })
          )
        : proceed
  );
  const opened = open(failing);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* blind() {
      const offer = yield* proposedFirst;
      blindNow.on = true;
      return {
        allowed: yield* confirmDelivery(offer, SHOWN, []),
        delivered: yield* deliveries.list,
      };
    }).pipe(
      under({
        entries: [],
        file: "unreadable",
        loopback: true,
        outcomes: new Map(),
        suiteRefused: new Map(),
        workerRefused: new Set(),
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isSome(exit.value.allowed));
  assert.deepEqual(exit.value.delivered, []);
});

test.each(["off page", "on page", "on page before upgrade"])(
  "a fixed copy loses its handed-over Allow when the default changes to an account signed in %s",
  async (scenario) => {
    const onPage = scenario !== "off page";
    provider.person = { email: "zed@example.com", id: "u-zed" };
    const { made, run } = world();
    const fixed: OAuthService = {
      ...slack,
      deliver: { secret: "SLACK_TEAM_TOKEN", worker: "slack" },
    };
    const first = await run(
      Effect.gen(function* allowedFixed() {
        yield* operatorApp;
        yield* registerServiceLive.handler(fixed).pipe(as("slack"));
        yield* connect(provider, "work", fixed);
        provider.person = { email: "zed.home@example.com", id: "u-zed-home" };
        yield* onPage ? signInOnPage("home") : connect(provider, "home", fixed);
        const refused = yield* confirmDelivery(
          fixed,
          { ...SHOWN, secret: "SLACK_TEAM_TOKEN" },
          []
        );
        assert.ok(Option.isNone(refused), Option.getOrUndefined(refused));
      }).pipe(under(nothing()))
    );
    assert.ok(Exit.isSuccess(first), String(first));
    const entry = readOf({ description: fixed, owner: "slack" });
    const exit = await run(
      Effect.gen(function* moved() {
        yield* registerDeclared;
        yield* refreshWork(made);
        yield* syncDeclared();
        assert.equal(
          made.secrets.get("SLACK_TEAM_TOKEN"),
          accessOf(made, "work")
        );
        const [original] = yield* copies.list;
        assert.ok(original?.allowed !== undefined);
        yield* setDefaultAccountLive.handler({
          account: "home",
          service: "slack",
        });
        yield* syncDeclared();
        const afterSwitch = made.secrets.get("SLACK_TEAM_TOKEN");
        assert.equal(afterSwitch, accessOf(made, onPage ? "home" : "work"));
        const [switched] = yield* copies.list;
        assert.ok(switched !== undefined);
        if (scenario === "on page before upgrade") {
          // An older version copied work's Allow onto home's record.
          yield* copies.set(switched.key, {
            ...switched,
            allowed: original.allowed,
          });
        }
        yield* setDefaultAccountLive.handler({
          account: "work",
          service: "slack",
        });
        yield* refreshWork(made);
        yield* syncDeclared();
        return { afterSwitch, switched };
      }).pipe(under(entry))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.equal(made.secrets.get("SLACK_TEAM_TOKEN"), exit.value.afterSwitch);
    assert.notEqual(
      made.secrets.get("SLACK_TEAM_TOKEN"),
      accessOf(made, "work")
    );
    assert.equal(exit.value.switched?.allowed, undefined);
  }
);

const WAITING_MOVES = [
  ["another name", declaredAs("slack", "SLACK_{ACCOUNT}_WAITING_MOVED")],
  ["another reader", declaredAs("slack-two", "SLACK_{ACCOUNT}_WAITING")],
] as const;

for (const [what, moved] of WAITING_MOVES) {
  test(`an account waiting for a sign-in has its copy taken back when a later file gives it ${what}`, async () => {
    provider.person = { email: "abe@example.com", id: "u-abe" };
    const { made, run } = world();
    const first = await run(
      Effect.gen(function* onPage() {
        yield* operatorApp;
        yield* registerDeclared;
        yield* signInOnPage("work");
      }).pipe(under(declaredAs("slack", "SLACK_{ACCOUNT}_WAITING")))
    );
    assert.ok(Exit.isSuccess(first), String(first));
    assert.equal(
      made.secrets.get("SLACK_WORK_WAITING"),
      accessOf(made, "work"),
      what
    );
    // The account now waits for its person: it cannot write the copy anywhere until then.
    made.changeAccount("slack", "work", (stored) => ({
      ...stored,
      status: "needs_sign_in",
    }));
    const later = await run(
      Effect.gen(function* edited() {
        yield* registerDeclared;
        yield* syncDeclared();
        return yield* copies.list;
      }).pipe(under(moved))
    );
    assert.ok(Exit.isSuccess(later), String(later));
    assert.equal(made.secrets.has("SLACK_WORK_WAITING"), false, what);
    assert.equal(made.secrets.has("SLACK_WORK_WAITING_MOVED"), false, what);
    assert.deepEqual(later.value, [], what);
  });
}

const OPERATOR_LOGIN = { "tailscale-user-login": "op@example.com" };

const unreadableFile = (): Declarations => ({
  entries: [],
  file: "unreadable",
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});

test("the Allow page offers no delivery its confirm would refuse: none for a declared id while the file does not read, nor while connect cannot tell", async () => {
  provider.person = { email: "bea@example.com", id: "u-bea" };
  const blindNow = { on: false };
  const made = makeWorld(
    {
      allow_logins: ["op@example.com"],
      deliver_to: { slack: ["slack"] },
    },
    ({ functionId, payload }, proceed) =>
      blindNow.on &&
      inScope("connect.declared-owners")(payload) &&
      functionId === stateGet.id
        ? Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId,
              message: "timed out",
            })
          )
        : proceed
  );
  const opened = open(made);
  onTestFinished(opened.close);
  const pageOf = deliverPageLive.handler({
    headers: OPERATOR_LOGIN,
    query_params: { account: "work", service: "slack" },
  });
  const exit = await opened.run(
    Effect.gen(function* offered() {
      const offer = yield* proposedFirst.pipe(under(nothing()));
      // Nothing declared: offered, so the page is the one that offers.
      const before = yield* pageOf.pipe(under(nothing()));
      const listedBefore = yield* deliveryStates(offer).pipe(under(nothing()));
      yield* registerDeclared.pipe(under(declaredDelivering));
      const unread = yield* pageOf.pipe(under(unreadableFile()));
      const listedUnread = yield* deliveryStates(offer).pipe(
        under(unreadableFile())
      );
      blindNow.on = true;
      const blind = yield* pageOf.pipe(under(nothing()));
      return { before, blind, listedBefore, listedUnread, unread };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { before, blind, listedBefore, listedUnread, unread } = exit.value;
  assert.equal(before.status_code, 200);
  assert.equal(listedBefore.length, 1);
  for (const page of [unread, blind]) {
    assert.equal(page.status_code, 404);
    assert.match(
      page.body,
      /Slack is kept where whoever runs this server declared it, so it is not allowed here\./u
    );
  }
  assert.deepEqual(listedUnread, []);
});

test("a delivery whose allow died never deletes a declared copy under its name, even one holding what the delivery wrote", async () => {
  provider.person = { email: "cy@example.com", id: "u-cy" };
  const { made, run } = world();
  const first = await run(allowedFirst.pipe(under(nothing())));
  assert.ok(Exit.isSuccess(first), String(first));
  const entry = declaredAs("slack", "SLACK_{ACCOUNT}_USER_TOKEN");
  const exit = await run(
    Effect.gen(function* both() {
      const [delivery] = yield* deliveries.list;
      assert.ok(delivery);
      yield* registerDeclared;
      // The delivery's record still there, as when its removal failed at the hand-over.
      yield* deliveries.set(delivery.key, delivery);
      // A sign-in on the page since: the account marked, its grant another; the copy holds the
      // same value the delivery wrote.
      made.changeAccount("slack", "work", (stored) => ({
        ...stored,
        begun_on_page: true,
        grant_generation: "signed-in-on-the-page",
      }));
      yield* deliverAll();
      return { copied: yield* copies.list, delivered: yield* deliveries.list };
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.delivered, []);
  assert.equal(exit.value.copied.length, 1);
  assert.equal(
    made.secrets.get("SLACK_WORK_USER_TOKEN"),
    accessOf(made, "work")
  );
});

test("a delivery record under a name that differs from the copy's only in case is not taken for a hand-over: it is never forgotten", async () => {
  provider.person = { email: "eli@example.com", id: "u-eli" };
  const { made, run } = world();
  const first = await run(allowedFirst.pipe(under(nothing())));
  assert.ok(Exit.isSuccess(first), String(first));
  const entry = declaredAs("slack", "SLACK_{ACCOUNT}_USER_TOKEN");
  const exit = await run(
    Effect.gen(function* caseApart() {
      const [delivery] = yield* deliveries.list;
      assert.ok(delivery);
      yield* registerDeclared;
      // A delivery of the same account under another spelling of the name: the stock secrets
      // worker keys by exact name, so its secret is another secret than the copy's.
      const other = { ...delivery, secret: "Slack_Work_User_Token" };
      made.secrets.set(other.secret, "kept-by-the-delivery");
      yield* deliveries.set(other.key, other);
      // The next check: the hand-over is looked at again.
      yield* syncDeclared();
      return yield* deliveries.list;
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value.map(({ secret }) => secret),
    ["Slack_Work_User_Token"]
  );
  assert.equal(
    made.secrets.get("Slack_Work_User_Token"),
    "kept-by-the-delivery"
  );
});

test("an Allow already in place for a declared id makes nothing again: intact it writes nothing, deleted it is not made again", async () => {
  provider.person = { email: "dee@example.com", id: "u-dee" };
  const { made, run } = world();
  const first = await run(allowedFirst.pipe(under(nothing())));
  assert.ok(Exit.isSuccess(first), String(first));
  const offer: OAuthService = {
    ...slack,
    deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
  };
  const exit = await run(
    Effect.gen(function* again() {
      // The file names the id but refuses its entry, so the delivery stays where it is.
      yield* registerDeclared;
      const before = made.writes;
      const intact = yield* confirmDelivery(offer, SHOWN, []);
      const wroteIntact = made.writes - before;
      made.secrets.delete("SLACK_WORK_USER_TOKEN");
      const deleted = yield* confirmDelivery(offer, SHOWN, []);
      return { deleted, intact, wroteIntact };
    }).pipe(
      under(
        readOf({
          description: offer,
          owner: "slack",
          store_as: { readers: [], secret: "SLACK_{ACCOUNT}_OTHER_COPY" },
        })
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isNone(exit.value.intact));
  assert.equal(exit.value.wroteIntact, 0);
  assert.ok(Option.isSome(exit.value.deleted));
  assert.equal(made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
});

test("whoever may no longer read a secret reads no new value, and somebody else's keeps its readers when it is not replaced", async () => {
  const { made, run } = world();
  const name = "NOTES_COPY";
  const paste = (value: string) =>
    put(
      notes,
      { readers: ["notes-worker"], secret: name },
      undefined,
      Redacted.make(value),
      name
    );
  const byHand = () => {
    made.secrets.set(name, "by-hand");
    made.readersOf.set(name, ["old-worker"]);
  };
  const readers = () => made.readersOf.get(name);
  const exit = await run(
    Effect.gen(function* replacing() {
      byHand();
      const during: unknown[] = [];
      made.afterWrite = (written) => {
        if (written === name) {
          during.push(readers());
        }
      };
      assert.equal(yield* paste("new"), "written");
      made.afterWrite = undefined;
      // The new value was read by neither until the readers were the ones declared.
      assert.deepEqual(during, [[]]);
      assert.deepEqual(readers(), ["notes-worker"]);
      yield* copies.remove("notes");

      // Who may read both reads on without a gap, also when it is not written after all.
      const both = ["notes-worker", "old-worker"];
      byHand();
      made.readersOf.set(name, both);
      const meanwhile: unknown[] = [];
      made.afterWrite = (written) => {
        if (written === name) {
          meanwhile.push(readers());
        }
      };
      assert.equal(yield* paste("for one of them"), "written");
      made.afterWrite = undefined;
      assert.deepEqual(meanwhile, [["notes-worker"]]);
      assert.deepEqual(readers(), ["notes-worker"]);
      yield* copies.remove("notes");
      byHand();
      made.readersOf.set(name, both);
      made.refuseWrites.add(name);
      assert.ok(Exit.isFailure(yield* Effect.exit(paste("refused"))));
      made.refuseWrites.clear();
      assert.deepEqual([made.secrets.get(name), readers()], ["by-hand", both]);
      yield* copies.remove("notes");

      // Written, and its readers could not be set: whoever read it before has no claim to what
      // somebody writes there after.
      byHand();
      made.afterWrite = (written) => {
        if (written === name) {
          made.refuseReaders.add(name);
        }
      };
      assert.ok(Exit.isFailure(yield* Effect.exit(paste("landed"))));
      made.afterWrite = undefined;
      made.refuseReaders.clear();
      made.secrets.set(name, "by-hand-after");
      yield* syncDeclared();
      assert.deepEqual(
        [made.secrets.get(name), readers()],
        ["by-hand-after", []]
      );
      yield* copies.remove("notes");

      // The store fails: still somebody else's.
      byHand();
      made.refuseWrites.add(name);
      assert.ok(Exit.isFailure(yield* Effect.exit(paste("refused"))));
      made.refuseWrites.clear();
      assert.deepEqual(
        [made.secrets.get(name), readers()],
        ["by-hand", ["old-worker"]]
      );
      yield* copies.remove("notes");

      // Its answer is lost, and it did write: the old readers never get that value.
      byHand();
      made.loseNextAnswer = true;
      assert.ok(Exit.isFailure(yield* Effect.exit(paste("landed"))));
      assert.deepEqual([made.secrets.get(name), readers()], ["landed", []]);
      // Pasted again, it is put right.
      yield* paste("landed");
      assert.deepEqual(readers(), ["notes-worker"]);
      yield* copies.remove("notes");

      // Connect's own copy, for another worker now: who is let go of never has it back, however
      // often the store refuses the write.
      byHand();
      made.secrets.delete(name);
      yield* paste("connect's own");
      made.readersOf.set(name, ["old-worker"]);
      made.refuseWrites.add(name);
      for (const value of ["connect's next", "connect's next"]) {
        assert.ok(Exit.isFailure(yield* Effect.exit(paste(value))));
        assert.deepEqual(
          [made.secrets.get(name), readers()],
          ["connect's own", []]
        );
      }
      made.refuseWrites.clear();
      assert.equal(yield* paste("connect's next"), "written");
      assert.deepEqual(readers(), ["notes-worker"]);
      yield* copies.remove("notes");

      // Somebody wrote in between, or made it anew with readers of its own.
      for (const [theirs, after] of [
        [undefined, ["old-worker"]],
        [["their-worker"], ["their-worker"]],
      ] as const) {
        byHand();
        made.beforeWrite = (written) => {
          if (written === name) {
            made.secrets.set(name, "theirs");
            if (theirs !== undefined) {
              made.readersOf.set(name, theirs);
            }
          }
        };
        assert.equal(yield* paste("late"), "kept_elsewhere");
        made.beforeWrite = undefined;
        assert.deepEqual(
          [made.secrets.get(name), readers()],
          ["theirs", after]
        );
        yield* copies.remove("notes");
      }

      // A copy from before connect set the readers itself is put right though its value stays.
      made.secrets.delete(name);
      yield* paste("same");
      made.readersOf.set(name, ["notes-worker", "old-worker"]);
      assert.equal(yield* paste("same"), "same");
      assert.deepEqual(readers(), ["notes-worker"]);
    }).pipe(under(nothing()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test.each(["the next check", "the entry's end", "a paste given up"] as const)(
  "somebody else's secret connect closed and never wrote is read by whoever read it before, from %s on",
  async (since) => {
    const { made, run } = world();
    const secret = "NETWORK_JOIN_KEY_COPY";
    const declared = readOf(joinNetwork);
    const paste = (replace: boolean) =>
      put(
        joinNetwork.description,
        joinNetwork.store_as,
        undefined,
        Redacted.make("pasted"),
        replace ? secret : undefined
      );
    const readers = () => made.readersOf.get(secret);
    const exit = await run(
      Effect.gen(function* cutOff() {
        yield* registerDeclared;
        made.secrets.set(secret, "by-hand");
        made.readersOf.set(secret, ["old-worker"]);
        const store = yield* TokenStore;

        // The store took the readers off, and its answer is lost.
        const lost = new TokenStoreFailed({
          operation: "set who may read a secret",
          reason: "down",
        });
        let asked = 0;
        const answerLost = yield* Effect.exit(
          paste(true).pipe(
            Effect.provideService(TokenStore, {
              ...store,
              setReaders: (...what) => {
                asked += 1;
                const set = store.setReaders(...what);
                return asked === 1
                  ? set.pipe(Effect.andThen(Effect.fail(lost)))
                  : set;
              },
            })
          )
        );
        assert.ok(Exit.isFailure(answerLost));
        assert.deepEqual(readers(), ["old-worker"]);
        // Given back at once, so whoever has it closes it for good.
        made.readersOf.set(secret, []);
        yield* syncDeclared();
        assert.deepEqual(readers(), []);

        // Not written, and the store does not give the readers back either: the next check does.
        for (const answered of [Effect.fail(lost), Effect.succeed(false)]) {
          made.readersOf.set(secret, ["old-worker"]);
          yield* Effect.exit(
            paste(true).pipe(
              Effect.provideService(TokenStore, {
                ...store,
                write: (...what) =>
                  what[0] === secret
                    ? Effect.suspend(() => {
                        made.refuseReaders.add(secret);
                        return answered;
                      })
                    : store.write(...what),
              })
            )
          );
          assert.deepEqual(readers(), []);
          made.refuseReaders.clear();
          yield* syncDeclared();
          assert.deepEqual(readers(), ["old-worker"]);
        }

        // Connect stops before it writes: nothing after runs.
        const stopped = yield* Effect.exit(
          paste(true).pipe(
            Effect.provideService(TokenStore, {
              ...store,
              write: (...what) =>
                what[0] === secret
                  ? Effect.die(new Error("stopped"))
                  : store.write(...what),
            })
          )
        );
        assert.ok(Exit.isFailure(stopped));
        assert.deepEqual(readers(), []);

        if (since === "a paste given up") {
          assert.equal(yield* paste(false), "kept_elsewhere");
        } else {
          yield* syncDeclared().pipe(
            under(since === "the next check" ? declared : nothing())
          );
        }
        assert.deepEqual(
          [made.secrets.get(secret), readers()],
          ["by-hand", ["old-worker"]]
        );

        // Given back once: whoever has it closed since keeps it so.
        made.readersOf.set(secret, []);
        yield* syncDeclared();
        assert.deepEqual(readers(), []);
      }).pipe(under(declared))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  }
);

test("a delivery is handed over as it is kept then: with what a check wrote since, and not at all once it was taken back", async () => {
  const { made, run } = world();
  const listed: AllowedDelivery = {
    account: "work",
    bindings: [],
    confirmed_at: "2026-12-19T12:00:00.000Z",
    key: "slack:work",
    secret: "SLACK_WORK_SECOND",
    service: "slack",
    suite: "slack",
    worker: "slack",
    written: "before",
  };
  const handover = { readers: ["slack"], secret: "SLACK_{ACCOUNT}_SECOND" };
  const exit = await run(
    Effect.gen(function* since() {
      yield* takeOverDeliveries("slack", handover, [listed]);
      const none = yield* copies.list;
      const written = yield* fingerprintOf(Redacted.make("newer"));
      made.secrets.set("SLACK_WORK_SECOND", "newer");
      const written_at = "2026-12-20T12:00:00.000Z";
      yield* deliveries.set(listed.key, { ...listed, written, written_at });
      yield* takeOverDeliveries("slack", handover, [listed]);
      const [copy] = yield* copies.list;
      return { copy, left: yield* deliveries.list, none, written, written_at };
    }).pipe(under(declaredAs("slack", "SLACK_{ACCOUNT}_SECOND")))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { copy, left, none, written, written_at } = exit.value;
  assert.deepEqual(none, []);
  assert.equal(copy?.written, written);
  assert.equal(copy.at, written_at, "since it was written, not allowed");
  assert.deepEqual(left, []);
});

test("a delivery cut off while it was written is handed over as written now, never at the time of the value before", async () => {
  const { made, run } = world();
  const LONG_AGO = "2026-01-01T00:00:00.000Z";
  const handover = { readers: ["slack"], secret: "SLACK_{ACCOUNT}_SECOND" };
  const exit = await run(
    Effect.gen(function* cutOff() {
      const [before, landed] = yield* Effect.all([
        fingerprintOf(Redacted.make("before")),
        fingerprintOf(Redacted.make("landed")),
      ]);
      const delivery: AllowedDelivery = {
        account: "work",
        bindings: [],
        confirmed_at: LONG_AGO,
        key: "slack:work",
        // Noted ahead of the write, whose answer never came.
        others: [
          { secret: "SLACK_WORK_SECOND", worker: "slack", written: landed },
        ],
        secret: "SLACK_WORK_SECOND",
        service: "slack",
        suite: "slack",
        worker: "slack",
        written: before,
        written_at: LONG_AGO,
      };
      const handedOver = Effect.fnUntraced(function* handedOver(value: string) {
        made.secrets.set("SLACK_WORK_SECOND", value);
        yield* deliveries.set(delivery.key, delivery);
        yield* takeOverDeliveries("slack", handover, [delivery]);
        const [copy] = yield* copies.list;
        assert.ok(copy !== undefined);
        yield* copies.remove(copy.key);
        return copy;
      });
      const kept = yield* handedOver("before");
      assert.deepEqual([kept.written, kept.at], [before, LONG_AGO]);
      const cut = yield* handedOver("landed");
      assert.equal(cut.written, landed);
      assert.ok(cut.at > LONG_AGO, cut.at);
    }).pipe(under(declaredAs("slack", "SLACK_{ACCOUNT}_SECOND")))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a hand-over onto a copy record under another name keeps that name as one left behind, and it is deleted", async () => {
  provider.person = { email: "eli@example.com", id: "u-eli" };
  const { made, run } = world();
  const onPage = await run(
    Effect.gen(function* signedIn() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInOnPage("work");
    }).pipe(under(declaredAs("slack", "SLACK_{ACCOUNT}_FIRST")))
  );
  assert.ok(Exit.isSuccess(onPage), String(onPage));
  assert.equal(made.secrets.get("SLACK_WORK_FIRST"), accessOf(made, "work"));
  made.secrets.set("SLACK_WORK_SECOND", "delivered-value");
  const second = declaredAs("slack", "SLACK_{ACCOUNT}_SECOND");
  const exit = await run(
    Effect.gen(function* handedOver() {
      const delivery: AllowedDelivery = {
        account: "work",
        bindings: [],
        confirmed_at: "2026-12-19T12:00:00.000Z",
        key: "slack:work",
        secret: "SLACK_WORK_SECOND",
        service: "slack",
        suite: "slack",
        worker: "slack",
        written: "0",
      };
      yield* deliveries.set(delivery.key, delivery);
      yield* takeOverDeliveries(
        "slack",
        { readers: ["slack"], secret: "SLACK_{ACCOUNT}_SECOND" },
        [delivery]
      );
      const kept = yield* copies.list;
      yield* syncDeclared();
      return kept;
    }).pipe(under(second))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value.flatMap((copy) =>
      (copy.leaving ?? []).map(({ secret }) => secret)
    ),
    ["SLACK_WORK_FIRST"]
  );
  assert.equal(made.secrets.has("SLACK_WORK_FIRST"), false);
});

test("connect says once that it cannot read what closes a suite, however often a worker registers meanwhile, and once when it reads again", async () => {
  const lines: string[] = [];
  const blindNow = { on: true };
  const made = makeWorld(
    {
      onLog: (_level, message) => {
        lines.push(message);
      },
    },
    ({ functionId, payload }, proceed) =>
      blindNow.on &&
      inScope("connect.declared-copies")(payload) &&
      functionId === stateList.id
        ? Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId,
              message: "timed out",
            })
          )
        : proceed
  );
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* retried() {
      for (const _try of [1, 2, 3]) {
        yield* Effect.exit(
          registerServiceLive.handler(notes).pipe(as("notes-worker"))
        );
      }
      blindNow.on = false;
      yield* registerServiceLive.handler(notes).pipe(as("notes-worker"));
    }).pipe(under(nothing()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    lines.filter((line) => line.startsWith("Reading which suites")),
    [
      "Reading which suites a declaration closes failed: unreadable",
      "Reading which suites a declaration closes works again",
    ]
  );
});

/** A key sent with its account's user as basic auth, whose worker proposes delivering it. */
const notesBasic: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "basic", type: "api_key" },
  connecting: { key_from: { url: "https://notes.example.com/keys" } },
  deliver: { secret: "NOTES_{ACCOUNT}_DELIVERED", worker: "notes-worker" },
  id: "notes",
  name: "Notes",
};

/** The key linked from connect's own link page, off the console's page, with this user. */
const linkBasic = (user: string) =>
  linkPageLive.handler({
    ...POSTED,
    query_params: {
      account: "ada",
      secret: "secret://NOTES_SRC",
      service: "notes",
      user,
    },
  });

test("a key linked again with another user is another credential: the copy never holds it", async () => {
  const made = makeWorld({ deliver_to: { notes: ["notes-worker"] } });
  const opened = open(made);
  onTestFinished(opened.close);
  const first = await opened.run(
    Effect.gen(function* allowed() {
      yield* registerServiceLive.handler(notesBasic).pipe(as("notes-worker"));
      made.secrets.set("NOTES_SRC", "k-first");
      yield* bindKey(
        "NOTES_SRC",
        "notes",
        undefined,
        destinationsOf(notesBasic)
      );
      yield* linkBasic("ada-user");
      const refused = yield* confirmDelivery(
        notesBasic,
        {
          account: "ada",
          secret: "NOTES_ADA_DELIVERED",
          suite: "notes",
          worker: "notes-worker",
        },
        []
      );
      assert.ok(Option.isNone(refused), Option.getOrUndefined(refused));
      // Linked again off the page while nothing is declared, the same key with another user;
      // the delivery follows it, as any delivery follows its account.
      yield* linkBasic("evil");
      yield* deliverAll();
    }).pipe(under(nothing()))
  );
  assert.ok(Exit.isSuccess(first), String(first));
  assert.equal(made.secrets.get("NOTES_ADA_DELIVERED"), "evil:k-first");
  const declared = await opened.run(
    Effect.gen(function* fileReads() {
      yield* registerDeclared;
      yield* deliverAll();
      yield* syncDeclared();
      return yield* copies.list;
    }).pipe(under(readOf({ description: notesBasic, owner: "notes-worker" })))
  );
  assert.ok(Exit.isSuccess(declared), String(declared));
  assert.deepEqual(declared.value, []);
  assert.equal(made.secrets.has("NOTES_ADA_DELIVERED"), false);
});

test("a delivery allowed before connect recorded the credential is handed over as it is, with no allow, and not kept current", async () => {
  provider.person = { email: "fay@example.com", id: "u-fay" };
  const { made, run } = world();
  const first = await run(
    Effect.gen(function* beforeRecords() {
      yield* allowedFirst;
      // As a delivery from before connect recorded the credential.
      const [delivery] = yield* deliveries.list;
      assert.ok(delivery);
      const { grant: _grant, ...older } = delivery;
      yield* deliveries.set(delivery.key, older);
    }).pipe(under(nothing()))
  );
  assert.ok(Exit.isSuccess(first), String(first));
  const held = made.secrets.get("SLACK_WORK_USER_TOKEN");
  const exit = await run(
    Effect.gen(function* declared() {
      yield* registerDeclared;
      yield* refreshWork(made);
      yield* deliverAll();
      yield* syncDeclared();
      return yield* copies.list;
    }).pipe(under(declaredAs("slack", "SLACK_{ACCOUNT}_USER_TOKEN")))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value.map(({ allowed, secret }) => ({ allowed, secret })),
    [{ allowed: undefined, secret: "SLACK_WORK_USER_TOKEN" }]
  );
  // Kept as it was, not renewed: the copy is the account's only after a sign-in on the page.
  assert.equal(made.secrets.get("SLACK_WORK_USER_TOKEN"), held);
  assert.notEqual(held, accessOf(made, "work"));
});

test("one delivery whose account cannot be read stops no other in the same check", async () => {
  provider.person = { email: "gus@example.com", id: "u-gus" };
  const unreadable = { key: "" };
  const made = makeWorld(
    { deliver_to: { slack: ["slack"] } },
    ({ functionId, payload }, proceed) =>
      unreadable.key !== "" &&
      inScope("connect.accounts")(payload) &&
      functionId === stateGet.id &&
      JSON.stringify(payload).includes(unreadable.key)
        ? Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId,
              message: "timed out",
            })
          )
        : proceed
  );
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* twoDeliveries() {
      yield* allowedFirst.pipe(under(nothing()));
      provider.person = { email: "gus.home@example.com", id: "u-gus-home" };
      const offer: OAuthService = {
        ...slack,
        deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
      };
      yield* connect(provider, "home", offer).pipe(under(nothing()));
      const refused = yield* confirmDelivery(
        offer,
        { ...SHOWN, account: "home", secret: "SLACK_HOME_USER_TOKEN" },
        []
      ).pipe(under(nothing()));
      assert.ok(Option.isNone(refused), Option.getOrUndefined(refused));
      const both = yield* deliveries.list;
      const entry = declaredAs("slack", "SLACK_{ACCOUNT}_USER_TOKEN");
      yield* registerDeclared.pipe(under(entry));
      // Both records back, as when the removal after the hand-over failed; home's account then
      // signed in elsewhere, work's not readable now.
      for (const delivery of both) {
        yield* deliveries.set(delivery.key, delivery);
      }
      made.changeAccount("slack", "home", (stored) => ({
        ...stored,
        grant_generation: "signed-in-elsewhere",
      }));
      unreadable.key = "slack:work";
      const checked = yield* Effect.exit(deliverAll().pipe(under(entry)));
      unreadable.key = "";
      return { checked, left: yield* deliveries.list };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.isSuccess(exit.value.checked), String(exit.value.checked));
  assert.deepEqual(
    exit.value.left.map(({ account }) => account),
    ["work"]
  );
});

test("a hand-over repeated after its removal failed, once a renewal rewrote the copy, forgets the delivery and refuses nothing", async () => {
  provider.person = { email: "hal@example.com", id: "u-hal" };
  const { made, run } = world();
  const first = await run(allowedFirst.pipe(under(nothing())));
  assert.ok(Exit.isSuccess(first), String(first));
  const entry = declaredAs("slack", "SLACK_{ACCOUNT}_USER_TOKEN");
  const exit = await run(
    Effect.gen(function* repeated() {
      const [delivery] = yield* deliveries.list;
      assert.ok(delivery);
      yield* registerDeclared;
      // Renewed from the same grant: the copy is rewritten, so the delivery's fingerprint is old.
      yield* refreshWork(made);
      yield* syncDeclared();
      // The delivery's record still there, as when its removal at the hand-over failed.
      yield* deliveries.set(delivery.key, delivery);
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  // connect starts again with the same file.
  const again = await run(
    Effect.gen(function* nextStart() {
      yield* registerDeclared;
      return {
        delivered: yield* deliveries.list,
        status: yield* declaredStatusLive.handler({}),
      };
    }).pipe(under(declaredAs("slack", "SLACK_{ACCOUNT}_USER_TOKEN")))
  );
  assert.ok(Exit.isSuccess(again), String(again));
  assert.equal(again.value.status.services[0]?.outcome, "accepted");
  assert.deepEqual(again.value.delivered, []);
  assert.equal(
    made.secrets.get("SLACK_WORK_USER_TOKEN"),
    accessOf(made, "work")
  );
});

test("a delivery that followed a new credential while its entry was refused keeps the credential it was allowed for, and goes once the entry is accepted", async () => {
  provider.person = { email: "ivy@example.com", id: "u-ivy" };
  const { made, run } = world();
  const first = await run(allowedFirst.pipe(under(nothing())));
  assert.ok(Exit.isSuccess(first), String(first));
  const offer: OAuthService = {
    ...slack,
    deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
  };
  const refusedEntry = readOf({
    description: offer,
    owner: "slack",
    store_as: { readers: [], secret: "SLACK_{ACCOUNT}_OTHER_COPY" },
  });
  const whileRefused = await run(
    Effect.gen(function* refused() {
      yield* registerDeclared;
      const [before] = yield* deliveries.list;
      yield* signInOnPage("work");
      yield* deliverAll();
      const [after] = yield* deliveries.list;
      return { after, before };
    }).pipe(under(refusedEntry))
  );
  assert.ok(Exit.isSuccess(whileRefused), String(whileRefused));
  const { after, before } = whileRefused.value;
  // It follows the account, as a delivery does, but never takes the new credential as allowed.
  assert.equal(
    made.secrets.get("SLACK_WORK_USER_TOKEN"),
    accessOf(made, "work")
  );
  assert.ok(before?.grant !== undefined);
  assert.equal(after?.grant, before?.grant);
  const accepted = await run(
    Effect.gen(function* acceptedNow() {
      yield* registerDeclared;
      yield* deliverAll();
      yield* syncDeclared();
      return {
        copied: yield* copies.list,
        delivered: yield* deliveries.list,
      };
    }).pipe(under(declaredAs("slack", "SLACK_{ACCOUNT}_USER_TOKEN")))
  );
  assert.ok(Exit.isSuccess(accepted), String(accepted));
  assert.deepEqual(accepted.value.delivered, []);
  assert.ok(
    accepted.value.copied.every(({ allowed }) => allowed === undefined)
  );
});

test("a copy record for another account, under a fixed name, hands no delivery over: the entry is refused and the delivery goes on", async () => {
  provider.person = { email: "jo.e1@example.com", id: "u-jo-e1" };
  const { made, run } = world();
  const fixed: OAuthService = {
    ...slack,
    deliver: { secret: "SLACK_TEAM", worker: "slack" },
  };
  const first = await run(
    Effect.gen(function* allowedFixed() {
      yield* operatorApp;
      yield* registerServiceLive.handler(fixed).pipe(as("slack"));
      yield* connect(provider, "work", fixed);
      const refused = yield* confirmDelivery(
        fixed,
        { ...SHOWN, secret: "SLACK_TEAM" },
        []
      );
      assert.ok(Option.isNone(refused), Option.getOrUndefined(refused));
      // A record for another account, written after the Allow: only its account tells it apart.
      yield* copies.set("slack", {
        account: "home",
        at: new Date(Date.now() + 86_400_000).toISOString(),
        key: "slack",
        readers: ["slack-two"],
        secret: "SLACK_TEAM",
        service: "slack",
        written: "stale",
      });
    }).pipe(under(nothing()))
  );
  assert.ok(Exit.isSuccess(first), String(first));
  const exit = await run(
    Effect.gen(function* declared() {
      yield* registerDeclared;
      const status = yield* declaredStatusLive.handler({});
      yield* refreshWork(made);
      yield* deliverAll();
      return { delivered: yield* deliveries.list, status };
    }).pipe(under(declaredAs("slack-two", "SLACK_TEAM")))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status.services[0]?.reason, "delivery_elsewhere");
  assert.equal(exit.value.delivered.length, 1);
  assert.equal(made.secrets.get("SLACK_TEAM"), accessOf(made, "work"));
});

test("a copy record older than the Allow hands no delivery over: the entry is refused and the delivery goes on", async () => {
  provider.person = { email: "jo.e2@example.com", id: "u-jo-e2" };
  const { made, run } = world();
  const first = await run(
    Effect.gen(function* stale() {
      yield* allowedFirst;
      yield* copies.set("slack:work", {
        account: "work",
        at: "2026-01-01T00:00:00.000Z",
        key: "slack:work",
        readers: [],
        secret: "SLACK_WORK_USER_TOKEN",
        service: "slack",
        written: "stale",
      });
    }).pipe(under(nothing()))
  );
  assert.ok(Exit.isSuccess(first), String(first));
  const exit = await run(
    Effect.gen(function* declared() {
      yield* registerDeclared;
      const status = yield* declaredStatusLive.handler({});
      yield* refreshWork(made);
      yield* deliverAll();
      return { delivered: yield* deliveries.list, status };
    }).pipe(under(declaredAs("slack-two", "SLACK_{ACCOUNT}_USER_TOKEN")))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status.services[0]?.reason, "delivery_elsewhere");
  assert.equal(exit.value.delivered.length, 1);
  assert.equal(
    made.secrets.get("SLACK_WORK_USER_TOKEN"),
    accessOf(made, "work")
  );
});

test("a dead delivery is taken back when the only declared copy is under a name differing in case: the store keeps the two apart", async () => {
  provider.person = { email: "jo.g1@example.com", id: "u-jo-g1" };
  const { made, run } = world();
  const first = await run(
    Effect.gen(function* allowedThenPage() {
      yield* allowedFirst;
      // Signed in again on the page since: the allow is dead once declared, the account marked.
      yield* signInOnPage("work");
    }).pipe(under(nothing()))
  );
  assert.ok(Exit.isSuccess(first), String(first));
  const exit = await run(
    Effect.gen(function* declared() {
      yield* registerDeclared;
      yield* deliverAll();
      yield* syncDeclared();
      return yield* deliveries.list;
    }).pipe(
      under(
        readOf({
          description: slack,
          owner: "slack",
          store_as: {
            readers: ["slack"],
            secret: "Slack_{ACCOUNT}_User_Token",
          },
        })
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, []);
  assert.equal(made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
  assert.equal(
    made.secrets.get("Slack_WORK_User_Token"),
    accessOf(made, "work")
  );
});

test("the Allow page answers a declared id in the confirm's own words, a delivery of it running or not", async () => {
  provider.person = { email: "jo.h1@example.com", id: "u-jo-h1" };
  const made = makeWorld({
    allow_logins: ["op@example.com"],
    deliver_to: { slack: ["slack"] },
  });
  const opened = open(made);
  onTestFinished(opened.close);
  const first = await opened.run(allowedFirst.pipe(under(nothing())));
  assert.ok(Exit.isSuccess(first), String(first));
  const exit = await opened.run(
    Effect.gen(function* refusedEntry() {
      yield* registerDeclared;
      return yield* deliverPageLive.handler({
        headers: OPERATOR_LOGIN,
        query_params: { account: "work", service: "slack" },
      });
    }).pipe(
      under(
        readOf({
          description: slack,
          owner: "slack",
          store_as: { readers: [], secret: "SLACK_{ACCOUNT}_OTHER" },
        })
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status_code, 404);
  assert.match(
    exit.value.body,
    /Slack is kept where whoever runs this server declared it, so it is not allowed here\./u
  );
  assert.doesNotMatch(exit.value.body, /hands nothing/u);
});
