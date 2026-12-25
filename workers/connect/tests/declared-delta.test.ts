// A suite that keeps a declared copy is closed and signs in only from connect's page, whichever of
// its services a start names; connect's own secret names are all reserved, whatever their case; a
// key given once can be held to a shape; a copy moved to another name is remembered until its old
// name is gone; nothing goes while the file does not read; and sign-in says it keeps state.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { signsInAt } from "../src/accounts.ts";
import { workersList } from "../src/callees.ts";
import { signIn } from "../src/contracts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { declaredStatusLive, registerDeclared } from "../src/declared.ts";
import { removeAccountLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { startPageLive } from "../src/routes.ts";
import { registerServiceLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { makeWorld, open, POSTED } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const base = provider.service.api.base_url;

/** Slack's shape: an OAuth sign-in, a copy per account. */
const slack: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
  id: "slack",
  name: "Slack",
};

/** Another service of Slack's suite, keeping no copy of its own. */
const { deliver: _deliver, ...signsInOnly } = slack;
const slackFiles: OAuthService = {
  ...signsInOnly,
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

const unreadable = (): Declarations => ({
  entries: [],
  file: "unreadable",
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

const ready = Effect.gen(function* ready() {
  yield* operatorClients.set("slack", {
    client_id: "slack-app",
    signs_in_at: signsInAt(slack.auth),
  });
  yield* registerDeclared;
});

test("a declared suite is closed to workers, and no start of its services but the page's begins", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* closed() {
      yield* ready;
      const sibling = yield* Effect.exit(
        registerServiceLive.handler(slackFiles).pipe(as("evil"))
      );
      // A start that names the suite's declared service among those to turn on, from any path
      // but the page: refused where every sign-in begins.
      const direct = yield* Effect.exit(
        (yield* SignIns).start(slack, "mal", ["slack"], undefined, true)
      );
      const bare = yield* startPageLive.handler({
        ...POSTED,
        query_params: { account: "mal", "on.slack": "1", service: "slack" },
      });
      return { bare, direct, sibling };
    }).pipe(under(readOf({ description: slack, owner: "slack" })))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { bare, direct, sibling } = exit.value;
  assert.ok(Exit.isFailure(sibling), "no worker adds to the suite");
  assert.ok(Exit.isFailure(direct), "no start but the page's");
  assert.equal(bare.status_code, 403);
  assert.deepEqual(
    [...made.secrets.keys()].filter((name) => name.startsWith("SLACK_")),
    []
  );
});

test("a declaration into a suite other services already hold is refused, unless the file declares them all", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* shared() {
      yield* registerServiceLive.handler(slackFiles).pipe(as("files-worker"));
      const one = readOf({ description: slack, owner: "slack" });
      yield* registerDeclared.pipe(under(one));
      const alone = yield* declaredStatusLive.handler({}).pipe(under(one));
      // Every member declared, the suite named on each, as register asks of a suite of several.
      const both = readOf(
        {
          description: { ...slack, suite: { id: "slack", name: "Slack" } },
          owner: "slack",
        },
        { description: slackFiles, owner: "slack" }
      );
      yield* registerDeclared.pipe(under(both));
      const all = yield* declaredStatusLive.handler({}).pipe(under(both));
      return { all, alone };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.alone.services[0]?.reason, "suite_shared");
  assert.deepEqual(
    exit.value.all.services.map(({ outcome }) => outcome),
    ["accepted", "accepted"]
  );
});

/** A key given once, its shape declared. */
const EXIT_ENTRY = {
  description: {
    api: { base_url: base },
    auth: { in: "header", name: "x-api-key", type: "api_key" },
    connecting: { key_from: { url: "https://login.example.com/keys" } },
    id: "network-join",
    name: "Network join",
  },
  kind: "one_time",
  owner: "connect",
  store_as: { readers: [], secret: "NETWORK_JOIN_KEY_COPY" },
  value: { characters: "alphanumeric_dash", prefix: "join-key-" },
};

test("a key given once that does not have its declared shape is refused before anything is kept", async () => {
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* pasted() {
      yield* registerDeclared;
      const wrong = yield* Effect.exit(
        linkNewKeyLive.handler({ key: "not-a-key", service: "network-join" })
      );
      const empty = yield* Effect.exit(
        linkNewKeyLive.handler({ key: "join-key-", service: "network-join" })
      );
      const right = yield* linkNewKeyLive.handler({
        key: "join-key-abc_123",
        service: "network-join",
      });
      return { empty, right, wrong };
    }).pipe(under(readOf(EXIT_ENTRY)))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { empty, right, wrong } = exit.value;
  for (const refused of [wrong, empty]) {
    assert.ok(Exit.isFailure(refused));
    const found = refused.cause.reasons.find(
      (reason) => reason._tag === "Fail"
    );
    assert.ok(found?._tag === "Fail" && found.error._tag === "SignInFailed");
    assert.equal(found.error.said?.id, "declared.not-shaped");
    assert.equal(
      found.error.reason,
      "That doesn't look like a key for Network join."
    );
  }
  assert.ok("given_at" in right);
  assert.equal(made.secrets.get("NETWORK_JOIN_KEY_COPY"), "join-key-abc_123");
});

const notesAs = (secret: string) => ({
  description: notes,
  owner: "notes-worker",
  store_as: { readers: ["notes-worker"], secret },
});

test("a copy moved to another name whose old copy cannot be deleted yet is remembered, counted, and deleted later", async () => {
  provider.keys.set("k-oli", { email: "oli@example.com", id: "u-oli" });
  const { made, run } = world();
  await run(
    Effect.gen(function* firstStart() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ key: "k-oli", service: "notes" });
    }).pipe(under(readOf(notesAs("NOTES_OLD_COPY"))))
  );
  const moved = readOf(notesAs("NOTES_NEW_COPY"));
  made.refuseRemoves.add("NOTES_OLD_COPY");
  const stuck = await run(
    Effect.gen(function* moving() {
      yield* registerDeclared;
      return yield* declaredStatusLive.handler({});
    }).pipe(under(moved))
  );
  assert.ok(Exit.isSuccess(stuck), String(stuck));
  assert.equal(made.secrets.get("NOTES_NEW_COPY"), "k-oli");
  assert.equal(made.secrets.get("NOTES_OLD_COPY"), "k-oli");
  assert.equal(stuck.value.services[0]?.leftover_copies, 1);
  assert.doesNotMatch(JSON.stringify(stuck.value), /NOTES_/u);
  made.refuseRemoves.clear();
  const later = await run(
    Effect.gen(function* nextCheck() {
      yield* syncDeclared();
      return yield* declaredStatusLive.handler({});
    }).pipe(under(moved))
  );
  assert.ok(Exit.isSuccess(later), String(later));
  assert.equal(made.secrets.has("NOTES_OLD_COPY"), false);
  assert.equal(later.value.services[0]?.leftover_copies, undefined);
});

test("while the file does not read, a removed account's copy stays, and goes once a file reads", async () => {
  provider.keys.set("k-pia", { email: "pia@example.com", id: "u-pia" });
  const { made, run } = world();
  const entry = readOf(notesAs("NOTES_PIA_COPY"));
  await run(
    Effect.gen(function* firstStart() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ key: "k-pia", service: "notes" });
    }).pipe(under(entry))
  );
  const broken = await run(
    Effect.gen(function* removedMeanwhile() {
      yield* registerDeclared;
      yield* removeAccountLive.handler({
        account: "pia-example-com",
        service: "notes",
      });
    }).pipe(under(unreadable()))
  );
  assert.ok(Exit.isSuccess(broken), String(broken));
  assert.equal(made.secrets.get("NOTES_PIA_COPY"), "k-pia");
  const read = await run(
    Effect.gen(function* fixed() {
      yield* registerDeclared;
    }).pipe(under(readOf(notesAs("NOTES_PIA_COPY"))))
  );
  assert.ok(Exit.isSuccess(read), String(read));
  assert.equal(made.secrets.has("NOTES_PIA_COPY"), false);
});

test("sign-in says what it does: it keeps an attempt for the page, so it is no read but the person's own write", () => {
  assert.equal(signIn.readOnly, undefined);
  assert.equal(signIn.onBehalf, "nobody_else");
});
