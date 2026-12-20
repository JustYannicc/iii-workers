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
import { takeOverDeliveries } from "../src/declared-deliveries.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { BegunOnPage } from "../src/declared-gate.ts";
import { declaredStatusLive, registerDeclared } from "../src/declared.ts";
import { confirmDelivery, deliverAll, deliveries } from "../src/deliver.ts";
import { listAccountsLive, setDefaultAccountLive } from "../src/functions.ts";
import { linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { operatorClients } from "../src/oauth.ts";
import { startPageLive } from "../src/routes.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import {
  declaredAccountLine,
  declaredAccountLook,
} from "../ui/src/declared.ts";
import { needsAttention, reconnectPlace } from "../ui/src/look.ts";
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
  assert.deepEqual(declaredAccountLook(suite, home), {
    label: "Not in use yet",
    status: "error",
  });
  assert.equal(
    declaredAccountLine(suite, home),
    "This Slack account was connected somewhere other than this page. Sign it in again here before it can be used."
  );
  assert.equal(reconnectPlace(suite, home).onRow, true);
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
  },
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
      return yield* copyPasted(slack, withoutMark, false);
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
      yield* takeOverDeliveries(
        "slack",
        { readers: ["slack"], secret: "SLACK_{ACCOUNT}_USER_TOKEN" },
        [
          {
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
          },
        ]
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

test("moving a fixed-name copy's default to an account without the mark ends its allow for good", async () => {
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
      yield* connect(provider, "home", fixed);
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
      const followed = made.secrets.get("SLACK_TEAM_TOKEN");
      yield* setDefaultAccountLive.handler({
        account: "home",
        service: "slack",
      });
      yield* syncDeclared();
      yield* setDefaultAccountLive.handler({
        account: "work",
        service: "slack",
      });
      yield* refreshWork(made);
      yield* syncDeclared();
      return followed;
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  // Kept current from the allow while work was the default...
  assert.notEqual(exit.value, undefined);
  // ...and not after the default went to home and came back.
  assert.equal(made.secrets.get("SLACK_TEAM_TOKEN"), exit.value);
  assert.notEqual(made.secrets.get("SLACK_TEAM_TOKEN"), accessOf(made, "work"));
});
