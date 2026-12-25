// A declared write begins only from connect's page in the console, and a later start never takes a
// live credential away: an entry refused, or a file missing or broken, keeps its copies, its
// accounts, its owner and its id; only a file that read cleanly and no longer names an entry lets
// its copies go, and a copy moved to another name keeps the old one until the new one is written.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { signsInAt } from "../src/accounts.ts";
import { workersList } from "../src/callees.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { declaredStatusLive, registerDeclared } from "../src/declared.ts";
import { listAccountsLive, signInLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { linkPageLive } from "../src/routes.ts";
import { recordedOwnerOf } from "../src/service-owners.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { declaredLines } from "../ui/src/declared.ts";
import { accountsFrom, serviceFrom } from "../ui/src/one-flow/from-rows.ts";
import { suitesOf } from "../ui/src/suites.ts";
import { asAccount, makeWorld, open, POSTED } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const base = provider.service.api.base_url;

/** A key service whose key says whose it is. */
const notes: Service = {
  api: { base_url: base },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://notes.example.com/keys" } },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};

/** Notes, its copy under one name its worker reads. */
const entryAs = (
  secret: string,
  readers: readonly string[] = ["notes-worker"]
) => ({
  description: notes,
  owner: "notes-worker",
  store_as: { readers, secret },
});

/** Slack's shape: an OAuth sign-in, a copy per account. */
const slack: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
  id: "slack",
  name: "Slack",
};

/** Declarations as a file that read, with CONNECT_DECLARED_LOOPBACK on for the stand-in. */
const readOf = (...entries: readonly unknown[]): Declarations => ({
  entries: judge(entries, true),
  file: "read",
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});

/** A file named but missing or broken, or none named: it declares nothing it can be trusted for. */
const unreadable = (
  file: "unreadable" | "unset" = "unreadable"
): Declarations => ({
  entries: [],
  file,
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
  )
);

const under =
  (declarations: Declarations) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(Declared, declarations),
      Effect.provide(running)
    );

const world = () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  return { made, run: opened.run };
};

/** Call as this connection, as the engine names a caller. */
const as =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::accounts::sign-in",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

test("a declared sign-in is refused to a worker and to the command line, and given to connect's console page", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* callers() {
      yield* operatorClients.set("slack", {
        client_id: "slack-app",
        signs_in_at: signsInAt(slack.auth),
      });
      yield* registerDeclared;
      const input = { account: "work", service: "slack" };
      const worker = yield* Effect.exit(
        signInLive.handler(input).pipe(as("aws"))
      );
      const cli = yield* Effect.exit(
        signInLive.handler(input).pipe(as("iii-cli:call"))
      );
      const page = yield* signInLive.handler(input).pipe(as("browser:tab-1"));
      // Any other service's link is as it was, for anyone.
      yield* registerServiceLive.handler(notes).pipe(as("notes-worker"));
      const other = yield* signInLive
        .handler({ account: "work", service: "notes" })
        .pipe(as("aws"));
      return { cli, other, page, worker };
    }).pipe(under(readOf({ description: slack, owner: "slack" })))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { cli, other, page, worker } = exit.value;
  for (const refused of [worker, cli]) {
    assert.ok(Exit.isFailure(refused));
    const found = refused.cause.reasons.find(
      (reason) => reason._tag === "Fail"
    );
    assert.ok(found?._tag === "Fail" && found.error._tag === "SignInFailed");
    assert.equal(found.error.said?.id, "declared.start-in-console");
  }
  assert.match(page.url, /\/connect\/start\?attempt=/u);
  assert.doesNotMatch(other.url, /attempt=/u);
});

test("a declared key is not linked from connect's own HTML page, only given in the console", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* linked() {
      yield* registerDeclared;
      return yield* linkPageLive.handler({
        ...POSTED,
        query_params: {
          account: "work",
          secret: "secret://SOMEONES_KEY",
          service: "notes",
        },
      });
    }).pipe(under(readOf(entryAs("NOTES_COPY"))))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status_code, 403);
  assert.match(
    exit.value.body,
    /given on the Connections page in iii&#39;s console/u
  );
});

test("only an OAuth sign-in or a key keeps a declared copy: a sign-in that begins anywhere else does not", () => {
  const client = {
    description: {
      ...notes,
      auth: {
        auth_method: "basic",
        token_endpoint: `${base}/token`,
        type: "client_credentials",
      },
      id: "machine",
      identity: undefined,
    },
    owner: "notes-worker",
    store_as: { readers: [], secret: "MACHINE_TOKEN" },
  };
  const { identity: _identity, ...description } = client.description;
  assert.equal(
    judge([{ ...client, description }], true)[0]?.reason,
    "store_as_auth"
  );
});

test("an entry refused at a later start keeps its copies and accounts, says refused, and its row can't check", async () => {
  provider.keys.set("k-una", { email: "una@example.com", id: "u-una" });
  const { made, run } = world();
  const first = await run(
    Effect.gen(function* firstStart() {
      yield* registerDeclared;
      return yield* linkNewKeyLive
        .handler({ key: "k-una", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
    }).pipe(under(readOf(entryAs("NOTES_COPY"))))
  );
  assert.ok(Exit.isSuccess(first), String(first));
  assert.equal(made.secrets.get("NOTES_COPY"), "k-una");
  // The next start: the entry now names a reader that is not its owner, and is refused.
  const second = await run(
    Effect.gen(function* secondStart() {
      yield* registerDeclared;
      yield* syncDeclared();
      return {
        accounts: (yield* listAccountsLive.handler({})).accounts,
        listed: yield* listServicesLive.handler({}),
        status: yield* declaredStatusLive.handler({}),
      };
    }).pipe(under(readOf(entryAs("NOTES_COPY", ["someone-else"]))))
  );
  assert.ok(Exit.isSuccess(second), String(second));
  const { accounts, listed, status } = second.value;
  assert.equal(made.secrets.get("NOTES_COPY"), "k-una");
  assert.equal(accounts.length, 1);
  assert.equal(status.services[0]?.outcome, "refused");
  const row = suitesOf(listed.services, accounts).find(
    ({ id }) => id === "notes"
  );
  assert.ok(row?.declared?.held);
  // Nothing can be given for it here: no account to add, and none to sign in again.
  assert.equal(serviceFrom(row).blocked, declaredLines(row).join(" "));
  assert.deepEqual(accountsFrom(row)[0]?.cannot, ["again", "app"]);
  assert.deepEqual(declaredLines(row), [
    "Notes can't be kept current right now, and there's nothing to do for it on this page: how it is set up on the server needs a look.",
  ]);
});

test("a file missing or broken at a later start keeps every copy, account, owner and id, and says the file did not read", async () => {
  provider.keys.set("k-vic", { email: "vic@example.com", id: "u-vic" });
  const { made, run } = world();
  const first = await run(
    Effect.gen(function* firstStart() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ key: "k-vic", service: "notes" });
    }).pipe(under(readOf(entryAs("NOTES_COPY"))))
  );
  assert.ok(Exit.isSuccess(first), String(first));
  const second = await run(
    Effect.gen(function* broken() {
      yield* registerDeclared;
      yield* syncDeclared();
      const intruder = yield* Effect.exit(
        registerServiceLive.handler(notes).pipe(as("intruder"))
      );
      return {
        accounts: (yield* listAccountsLive.handler({})).accounts,
        intruder,
        listed: yield* listServicesLive.handler({}),
        owner: yield* recordedOwnerOf("notes"),
        status: yield* declaredStatusLive.handler({}),
      };
    }).pipe(under(unreadable()))
  );
  assert.ok(Exit.isSuccess(second), String(second));
  const { accounts, intruder, listed, owner, status } = second.value;
  assert.equal(made.secrets.get("NOTES_COPY"), "k-vic");
  assert.equal(accounts.length, 1);
  assert.deepEqual(owner, Option.some("notes-worker"));
  assert.ok(Exit.isFailure(intruder), "no worker takes the id meanwhile");
  assert.equal(status.file, "unreadable");
  assert.deepEqual(
    status.services.map(({ id, reason }) => [id, reason]),
    [["notes", "file_unreadable"]]
  );
  const row = suitesOf(listed.services, accounts).find(
    ({ id }) => id === "notes"
  );
  assert.ok(row?.declared?.held);
});

test("only a file that read and no longer names an entry lets its copies go, and only what connect wrote", async () => {
  provider.keys.set("k-wes", { email: "wes@example.com", id: "u-wes" });
  const { made, run } = world();
  await run(
    Effect.gen(function* firstStart() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ key: "k-wes", service: "notes" });
    }).pipe(under(readOf(entryAs("NOTES_COPY"))))
  );
  assert.equal(made.secrets.get("NOTES_COPY"), "k-wes");
  const removed = await run(
    Effect.gen(function* withoutIt() {
      yield* registerDeclared;
      return yield* recordedOwnerOf("notes");
    }).pipe(under(readOf()))
  );
  assert.ok(Exit.isSuccess(removed), String(removed));
  assert.equal(made.secrets.has("NOTES_COPY"), false);
  assert.deepEqual(removed.value, Option.none());
});

test("a copy moved to another name keeps the old one until the new one is written and read back", async () => {
  provider.keys.set("k-xia", { email: "xia@example.com", id: "u-xia" });
  const { made, run } = world();
  await run(
    Effect.gen(function* firstStart() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ key: "k-xia", service: "notes" });
    }).pipe(under(readOf(entryAs("NOTES_OLD_COPY"))))
  );
  assert.equal(made.secrets.get("NOTES_OLD_COPY"), "k-xia");
  // The next start moves it; its first write fails.
  const next = readOf(entryAs("NOTES_NEW_COPY"));
  made.failNextWrite = true;
  const failed = await run(registerDeclared.pipe(under(next)));
  assert.ok(Exit.isSuccess(failed), String(failed));
  assert.equal(made.secrets.get("NOTES_OLD_COPY"), "k-xia");
  assert.equal(made.secrets.has("NOTES_NEW_COPY"), false);
  // Written at the next check: the new one first, then the old one goes.
  const moved = await run(syncDeclared().pipe(under(next)));
  assert.ok(Exit.isSuccess(moved), String(moved));
  assert.equal(made.secrets.get("NOTES_NEW_COPY"), "k-xia");
  assert.equal(made.secrets.has("NOTES_OLD_COPY"), false);
});

test("a file no longer named in the environment holds what was declared before, as a broken one does", async () => {
  provider.keys.set("k-yan", { email: "yan@example.com", id: "u-yan" });
  const { made, run } = world();
  await run(
    Effect.gen(function* firstStart() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ key: "k-yan", service: "notes" });
    }).pipe(under(readOf(entryAs("NOTES_COPY"))))
  );
  const unset = await run(
    Effect.gen(function* withoutFile() {
      yield* registerDeclared;
      yield* syncDeclared();
      return yield* recordedOwnerOf("notes");
    }).pipe(under(unreadable("unset")))
  );
  assert.ok(Exit.isSuccess(unset), String(unset));
  assert.equal(made.secrets.get("NOTES_COPY"), "k-yan");
  assert.deepEqual(unset.value, Option.some("notes-worker"));
});
