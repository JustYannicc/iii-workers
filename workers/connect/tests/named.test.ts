// Whether the person chose an account's name (`named`): a sign-in, a key or an import under a name
// they gave, or a rename, says so, and keeps saying so through every sign-in again; a name connect
// gave (main, or a label taken from the identity) does not. The page hides connect's tag until then.
import assert from "node:assert/strict";

import { Effect, Exit, Schema } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import {
  findAccount,
  namedIn,
  publicAccounts,
  saveAccount,
  services,
  signsInAt,
} from "../src/accounts.ts";
import { Account } from "../src/contracts.ts";
import type { Service, importAccount } from "../src/contracts.ts";
import { renameAccountLive, signInLive } from "../src/functions.ts";
import { importLive } from "../src/importer.ts";
import { bindKey } from "../src/key-bindings-store.ts";
import { destinationsOf } from "../src/key-bindings.ts";
import { link, linkNewKeyLive } from "../src/keys.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { startPageLive } from "../src/routes.ts";
import { registerServiceLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import { sample } from "../ui/fixtures/sample.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { Mutable } from "../ui/src/suites.ts";
import { asAccount, connect, makeWorld, open, POSTED } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const ADA = { email: "ada@example.com", id: "u-1" };

const world = () => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  return { made, run: opened.run };
};

/** Whether each account of the suite has a name the person chose, by name. */
const namedOf = (suite: string) =>
  publicAccounts(suite).pipe(
    Effect.map((accounts) =>
      Object.fromEntries(
        accounts.map((account) => [account.account, account.named])
      )
    )
  );

/**
 * A sign-in as the page starts it: connect::accounts::sign-in makes the link, connect's start page
 * is posted from it, and the service's consent comes back.
 */
const signInThroughLink = (account?: string) =>
  Effect.gen(function* throughLink() {
    yield* services.set(provider.service.id, provider.service);
    const { url } = yield* signInLive.handler(
      account === undefined
        ? { service: provider.service.id }
        : { account, service: provider.service.id }
    );
    const started = yield* startPageLive.handler({
      ...POSTED,
      query_params: Object.fromEntries(new URL(url).searchParams),
    });
    const location = started.headers?.location;
    assert.ok(location !== undefined, "the start page sends the browser on");
    return yield* (yield* SignIns).finish(provider.consent(location));
  });

test("a sign-in under connect's default name is not named, one under a name given is", async () => {
  provider.person = ADA;
  const { run } = world();
  const exit = await run(
    Effect.gen(function* signIns() {
      const unnamed = yield* signInThroughLink();
      provider.person = { email: "work@example.com", id: "u-2" };
      const given = yield* signInThroughLink("work");
      return { given, named: yield* namedOf("tasks"), unnamed };
    })
  );
  provider.person = ADA;
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.unnamed.record.account, "main");
  assert.equal(exit.value.unnamed.record.named, undefined);
  assert.equal(exit.value.given.record.named, true);
  assert.deepEqual(exit.value.named, { main: false, work: true });
});

test("a rename names the account, and a sign-in again keeps the name chosen", async () => {
  provider.person = ADA;
  const { run } = world();
  const exit = await run(
    Effect.gen(function* renamed() {
      yield* connect(provider, "main");
      const before = yield* namedOf("tasks");
      yield* renameAccountLive.handler({
        account: "main",
        service: "tasks",
        to: "personal",
      });
      const after = yield* namedOf("tasks");
      // Signed in again, as the page does for an account it shows: by the account's own name.
      yield* connect(provider, "main");
      return { after, again: yield* namedOf("tasks"), before };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.before, { main: false });
  assert.deepEqual(exit.value.after, { main: true });
  assert.deepEqual(exit.value.again, { main: true });
});

test("a sign-in again of an account connect named, by its name, does not name it", async () => {
  provider.person = ADA;
  const { run } = world();
  const exit = await run(
    Effect.gen(function* again() {
      yield* signInThroughLink();
      yield* signInThroughLink("main");
      return yield* namedOf("tasks");
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { main: false });
});

/** A key service whose key says whose it is. */
const notes: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://notes.example.com/keys" } },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};

const asWorker = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker: "notes" },
    functionId: "connect::services::register",
    invocationId: "test",
    recognised: Effect.succeed("recognised" as const),
    within: undefined,
  });

test("a key named by connect from whom it is is not named; a key linked under a name given is", async () => {
  provider.keys.set("k-ada", { email: "ada@example.com", id: "u-ada" });
  provider.keys.set("k-work", { email: "work@example.com", id: "u-work" });
  const { made, run } = world();
  made.secrets.set("NOTES_WORK", "k-work");
  const exit = await run(
    Effect.gen(function* keys() {
      yield* registerServiceLive.handler(notes).pipe(asWorker);
      const byIdentity = yield* linkNewKeyLive
        .handler({ key: "k-ada", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      yield* bindKey("NOTES_WORK", "notes", undefined, destinationsOf(notes));
      const given = yield* link({
        account: "work",
        secret: "secret://NOTES_WORK",
        service: "notes",
      });
      return { byIdentity, given };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.byIdentity.account, "ada-example-com");
  assert.equal(exit.value.byIdentity.named, false);
  assert.equal(exit.value.given.named, true);
});

test("connect's own form names the account only when the person changed the name it suggested", () => {
  assert.equal(namedIn({ account: "main", suggested: "main" }, "main"), false);
  assert.equal(namedIn({ account: "work", suggested: "main" }, "work"), true);
  assert.equal(namedIn({ account: "work", named: "1" }, "work"), true);
  assert.equal(namedIn({ account: "work" }, "work"), false);
});

/** A sign-in made somewhere else: its refresh token and the app it was issued to. */
const elsewhere = async () => {
  provider.person = ADA;
  const made = makeWorld();
  const { close, run } = open(made);
  const exit = await run(connect(provider, "main"));
  await close();
  assert.ok(Exit.isSuccess(exit));
  const grant = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({ client_id: Schema.String, refresh_token: Schema.String })
    )
  )(made.secrets.get(tokenName("tasks", "main")) ?? "{}");
  return { clientId: grant.client_id, refreshToken: grant.refresh_token };
};

test("an account imported under a name given is named; one imported under connect's is not", async ({
  onTestFinished: finished,
}) => {
  provider.rotates = false;
  finished(() => {
    provider.rotates = true;
  });
  const keeps = {
    ...provider.service,
    auth: { ...provider.service.auth, rotating_refresh_tokens: false },
  };
  const imported = async (account?: string) => {
    const { clientId, refreshToken } = await elsewhere();
    const { made, run } = world();
    made.secrets.set("IMPORT_TASKS", refreshToken);
    const exit = await run(
      Effect.gen(function* bringIn() {
        yield* services.set(keeps.id, keeps);
        yield* operatorClients.set("tasks", {
          client_id: clientId,
          signs_in_at: signsInAt(provider.service.auth),
        });
        const input: Mutable<typeof importAccount.input.Type> = {
          client_id: clientId,
          refresh_token: "secret://IMPORT_TASKS",
          service: "tasks",
        };
        if (account !== undefined) {
          input.account = account;
        }
        return yield* importLive.handler(input);
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  const given = await imported("personal");
  assert.equal(given.account, "personal");
  assert.equal(given.named, true);
  const unnamed = await imported();
  assert.equal(unnamed.account, "main");
  assert.equal(unnamed.named, false);
});

test("a record from before named was kept is not named, and an answer without it decodes as not named", async () => {
  provider.person = ADA;
  const { run } = world();
  const exit = await run(
    Effect.gen(function* before() {
      yield* connect(provider, "main");
      // As a record written before the field: everything but `named`.
      const { named: _named, ...stored } = yield* findAccount("tasks", "main");
      yield* saveAccount({ ...stored, account: "old" });
      return yield* namedOf("tasks");
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.old, false);
  const [first] = sample.accounts;
  assert.ok(first !== undefined);
  // The page's own type leaves the address open, since it is not kept for the next visit.
  const { sign_in_url = "", ...rest } = first;
  const { named: _shown, ...older } = Schema.encodeSync(Account)({
    ...rest,
    sign_in_url,
  });
  const decoded = Schema.decodeUnknownSync(Account)(older);
  assert.equal(decoded.named, undefined);
  // The page reads an answer that does not say as not named.
  const rows = suitesOf(sample.services, [decoded]).flatMap(
    (suite) => suite.accounts
  );
  assert.deepEqual(
    rows.map((row) => [row.account, row.named]),
    [["work", false]]
  );
});

test("the page's rows carry whether each account's name was chosen", () => {
  const rows = suitesOf(sample.services, sample.accounts)
    .flatMap((suite) => suite.accounts)
    .map((row) => [row.account, row.named]);
  const google = suitesOf(sample.services, sample.accounts).find(
    (suite) => suite.id === "google"
  );
  assert.deepEqual(
    google?.accounts.map((row) => [row.account, row.named]),
    [
      ["main", false],
      ["work", true],
    ]
  );
  assert.ok(rows.length > 2);
});

/** connect's start page, posted from its own form with these fields. */
const start = (query: Readonly<Record<string, string>>) =>
  startPageLive.handler({ ...POSTED, query_params: query });

test("a named sign-in that could not start offers a retry that still says the name was given", async () => {
  // An OAuth service waiting for an app nobody set: the sign-in cannot start, the page offers Try again.
  const waiting = {
    ...provider.service,
    auth: { ...provider.service.auth, client: { type: "operator" as const } },
  };
  const { run } = world();
  const exit = await run(
    Effect.gen(function* retried() {
      yield* services.set(waiting.id, waiting);
      return {
        asSuggested: yield* start({
          account: "main",
          service: "tasks",
          suggested: "main",
        }),
        byLink: yield* start({ account: "work", named: "1", service: "tasks" }),
        changed: yield* start({
          account: "work",
          service: "tasks",
          suggested: "main",
        }),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { asSuggested, byLink, changed } = exit.value;
  assert.equal(byLink.status_code, 502);
  assert.match(byLink.body, /Try again/u);
  assert.match(byLink.body, /named=1/u);
  assert.match(changed.body, /named=1/u);
  assert.doesNotMatch(asSuggested.body, /named=1/u);
});
