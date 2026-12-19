// Services whoever runs the engine declares in CONNECT_DESCRIPTIONS_FILE: each entry is judged,
// registered through connect::services::register's own handler as its owner, owned by that worker
// for good, drawn on the page whether its owner runs or not, and its credential copied where the
// declaration says, with connect and exactly the declared readers, written only over what connect
// wrote and taken back when the entry, its readers or the account go.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Exit, Option } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { services, signsInAt } from "../src/accounts.ts";
import { workersList } from "../src/callees.ts";
import { declaredStatus } from "../src/contracts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { Declared, judge, loadDeclarations } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { ownerState } from "../src/declared-rows.ts";
import { declaredStatusLive, registerDeclared } from "../src/declared.ts";
import { deliveryStates } from "../src/deliver.ts";
import { checkAccountLive, removeAccountLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { operatorClients } from "../src/oauth.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { tokenName } from "../src/token-store.ts";
import { declaredLines } from "../ui/src/declared.ts";
import { accountLook, suiteLook } from "../ui/src/look.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { SuiteRow } from "../ui/src/suites.ts";
import { asAccount, connect, makeWorld, open } from "./harness.ts";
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

/** A token with no user in it: who it is, is what it can see. */
const dns: Service = {
  ...notes,
  id: "dns",
  identity: { id: "result.0.id", name: "result.0.name", path: "/api/zones" },
  name: "DNS provider",
};

/** A key its owner uses once, never checked. */
const exitNode: Service = {
  api: { base_url: base },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://login.example.com/keys" } },
  id: "home-exit-node",
  name: "Home exit node",
};

/** Slack's shape: an OAuth sign-in with an app whoever runs the engine gives, delivered per account. */
const slack: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
  id: "slack",
  name: "Slack",
};

const NOTES_ENTRY = {
  description: notes,
  owner: "notes-worker",
  store_as: { readers: ["notes-worker"], secret: "NOTES_{ACCOUNT}_KEY" },
};
const DNS_ENTRY = {
  description: dns,
  owner: "connect",
  store_as: { readers: [], secret: "DNS_API_TOKEN" },
};
const EXIT_ENTRY = {
  description: exitNode,
  kind: "one_time",
  owner: "tailscale",
  store_as: { readers: ["tailscale"], secret: "TS_AUTH_KEY" },
};

/** Slack's shape with no copy of its own. */
const { deliver: _deliver, ...signsInOnly } = slack;
/** A one_time entry with no copy. */
const { store_as: _storeAs, ...noCopy } = EXIT_ENTRY;

const declarationsOf = (...entries: readonly unknown[]): Declarations => ({
  entries: judge(entries),
  file: "read",
  outcomes: new Map(),
  workerRefused: new Set(),
});

/** The engine's workers as engine::workers::list answers: a name, its state, the version it reports. */
const running = (...names: readonly string[]) =>
  serve(
    implement(workersList, () =>
      Effect.succeed({
        workers: [
          ...names.map((name) => ({
            name,
            status: "connected",
            version: "1.0.0",
          })),
          { name: "gone", status: "disconnected", version: null },
        ],
      })
    )
  );

const ALL = ["notes-worker", "connect", "tailscale", "slack"] as const;

/** One world, its declarations and the workers running, for every run of a test. */
const world = (declarations: Declarations, names: readonly string[] = ALL) => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  const within = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(Declared, declarations),
      Effect.provide(running(...names))
    );
  return { made, run: opened.run, within };
};

/** Call as this worker, as the engine names a caller. */
const asWorker =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::services::register",
      invocationId: "test",
      within: undefined,
    });

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "it failed");
  const found = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(found?._tag === "Fail", "with a failure of its own");
  return found.error;
};

/** The page's row for a service, from what connect lists. */
const rowOf = (
  listed: typeof listServicesLive.handler extends (
    input: never
  ) => Effect.Effect<infer A, infer _E, infer _R>
    ? A
    : never,
  accounts: Parameters<typeof suitesOf>[1],
  id: string
): SuiteRow => {
  const found = suitesOf(listed.services, accounts).find(
    (suite) => suite.id === id
  );
  assert.ok(found, `the page draws ${id}`);
  return found;
};

test("an entry is refused with a reason code for each rule it breaks, and the others are taken", () => {
  const judged = judge([
    { description: notes },
    NOTES_ENTRY,
    { ...NOTES_ENTRY, owner: "other" },
    { ...DNS_ENTRY, store_as: { readers: ["someone"], secret: "DNS_A" } },
    {
      ...DNS_ENTRY,
      description: { ...dns, id: "dns-2" },
      store_as: { readers: ["connect", "web"], secret: "DNS_B" },
    },
    {
      ...DNS_ENTRY,
      description: { ...dns, id: "dns-3" },
      store_as: { readers: [], secret: "connect.dns.main" },
    },
    {
      description: { ...slack, id: "slack-2" },
      owner: "slack",
      store_as: { readers: [], secret: "SLACK_COPY" },
    },
    {
      description: { ...slack, id: "slack-3" },
      owner: "someone-else",
    },
    { ...EXIT_ENTRY, description: { ...signsInOnly, id: "x-1" } },
    { ...noCopy, description: { ...exitNode, id: "x-2" } },
    {
      ...EXIT_ENTRY,
      description: { ...exitNode, id: "x-3", identity: notes.identity },
    },
    {
      ...EXIT_ENTRY,
      description: { ...exitNode, id: "x-4" },
      store_as: { readers: [], secret: "TS_{ACCOUNT}_KEY" },
    },
    EXIT_ENTRY,
  ]);
  assert.deepEqual(
    judged.map(({ reason }) => reason ?? "taken"),
    [
      "entry_unreadable",
      "taken",
      "id_twice",
      "readers_not_owner",
      "readers_not_owner",
      "store_as_name",
      "store_as_and_deliver",
      "deliver_not_owner",
      "one_time_not_key",
      "one_time_without_store_as",
      "one_time_identity",
      "one_time_per_account",
      "taken",
    ]
  );
});

test("the file is read from where CONNECT_DESCRIPTIONS_FILE says, relative to connect's folder or absolute; unset or unreadable declares nothing", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "connect-declared-"));
  onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  writeFileSync(
    path.join(folder, "declared.json"),
    JSON.stringify({ services: [NOTES_ENTRY, { owner: "x" }] })
  );
  writeFileSync(path.join(folder, "broken.json"), "{ services: ");
  const relative = loadDeclarations(
    { CONNECT_DESCRIPTIONS_FILE: "declared.json" },
    folder
  );
  assert.equal(relative.file, "read");
  assert.deepEqual(
    relative.entries.map(({ id, reason }) => [id, reason ?? "taken"]),
    [
      ["notes", "taken"],
      [null, "entry_unreadable"],
    ]
  );
  const absolute = loadDeclarations({
    CONNECT_DESCRIPTIONS_FILE: path.join(folder, "declared.json"),
  });
  assert.equal(absolute.entries.length, 2);
  assert.equal(loadDeclarations({}).file, "unset");
  assert.equal(
    loadDeclarations({ CONNECT_DESCRIPTIONS_FILE: "broken.json" }, folder).file,
    "unreadable"
  );
  assert.equal(
    loadDeclarations({ CONNECT_DESCRIPTIONS_FILE: "missing.json" }, folder)
      .file,
    "unreadable"
  );
});

test("each description gets register's own checks: an address of the local network or a plain-HTTP one is refused, and the other entries still start", async () => {
  const declarations = declarationsOf(
    {
      ...DNS_ENTRY,
      // check-public: allow-next-line a made-up host of a local network, which the test needs refused
      description: { ...dns, api: { base_url: "http://printer.local" } },
    },
    {
      ...NOTES_ENTRY,
      description: {
        ...notes,
        id: "near",
        // check-public: allow-next-line a made-up host of a local network, which the test needs refused
        identity: { id: "id", url: "http://router.home.arpa/whoami" },
      },
    },
    NOTES_ENTRY
  );
  const { run, within } = world(declarations);
  const exit = await run(
    Effect.gen(function* started() {
      yield* registerDeclared;
      return yield* declaredStatusLive.handler({});
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value.services.map(({ id, outcome, phrase, reason }) => ({
      id,
      outcome,
      phrase,
      reason,
    })),
    [
      {
        id: "dns",
        outcome: "refused",
        phrase: "services.unsafe-address",
        reason: "description_refused",
      },
      {
        id: "near",
        outcome: "refused",
        phrase: "services.identity-url",
        reason: "description_refused",
      },
      {
        id: "notes",
        outcome: "accepted",
        phrase: undefined,
        reason: undefined,
      },
    ]
  );
  // The status never carries a description or a secret's name.
  assert.doesNotMatch(JSON.stringify(exit.value), /NOTES_|base_url|x-api-key/u);
});

test("a check redirected to a host of the local network is not followed: the paste is refused and nothing is kept", async () => {
  provider.keys.set("k-near", { email: "near@example.com", id: "u-near" });
  const declarations = declarationsOf({
    ...NOTES_ENTRY,
    description: {
      ...notes,
      identity: { id: "id", name: "email", path: "/api/to-near" },
    },
  });
  const { made, run, within } = world(declarations);
  const exit = await run(
    Effect.gen(function* pasted() {
      yield* registerDeclared;
      return yield* Effect.exit(
        linkNewKeyLive.handler({ key: "k-near", service: "notes" })
      );
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  // The redirect itself is the answer: connect never asked the host it pointed at.
  const why = failure(exit.value);
  assert.equal(why._tag, "SignInFailed");
  assert.equal(why.said?.id, "keys.check-answered");
  assert.deepEqual(
    [...made.secrets.values()].filter((v) => v === "k-near"),
    []
  );
});

test("store_as in a description a worker registers is refused", async () => {
  const { run, within } = world(declarationsOf());
  const exit = await run(
    registerServiceLive
      .handler({ ...notes, store_as: { readers: [], secret: "NOTES_COPY" } })
      .pipe(asWorker("notes"), within)
  );
  const refused = failure(exit);
  assert.equal(refused._tag, "ServiceRejected");
  assert.equal(refused.said?.id, "services.store-as-declared");
});

test("a declared id is its owner's: a worker that registered it before is overwritten, and one registering it after is refused", async () => {
  const declarations = declarationsOf(NOTES_ENTRY);
  const { run, within } = world(declarations);
  const exit = await run(
    Effect.gen(function* owned() {
      // Before connect read the declaration: a worker took the id.
      yield* registerServiceLive
        .handler({ ...notes, name: "Notes Elsewhere" })
        .pipe(
          asWorker("intruder"),
          Effect.provideService(Declared, declarationsOf())
        );
      yield* registerDeclared;
      const stored = yield* services.get("notes");
      const after = yield* Effect.exit(
        registerServiceLive.handler(notes).pipe(asWorker("intruder"))
      );
      const owner = yield* Effect.exit(
        registerServiceLive.handler(notes).pipe(asWorker("notes-worker"))
      );
      const status = yield* declaredStatusLive.handler({});
      return { after, owner, status, stored };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, owner, status, stored } = exit.value;
  assert.equal(Option.getOrUndefined(stored)?.name, "Notes");
  for (const refused of [after, owner]) {
    const why = failure(refused);
    assert.equal(why._tag, "ServiceRejected");
    assert.equal(why.said?.id, "services.declared");
    assert.doesNotMatch(why.reason, /intruder|notes-worker|NOTES_/u);
  }
  assert.deepEqual(status.services[0], {
    id: "notes",
    outcome: "accepted",
    owner: "notes-worker",
    owner_running: "yes",
    worker_refused: true,
  });
});

test("a pasted key is kept for its account, then copied under its account's name for exactly connect and the owner", async () => {
  provider.keys.set("k-ada", { email: "ada@example.com", id: "u-ada" });
  const { made, run, within } = world(declarationsOf(NOTES_ENTRY));
  const exit = await run(
    Effect.gen(function* pasted() {
      yield* registerDeclared;
      const account = yield* linkNewKeyLive
        .handler({ key: "k-ada", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      return { account, listed: yield* listServicesLive.handler({}) };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { account, listed } = exit.value;
  assert.equal(account.account, "ada-example-com");
  assert.equal(made.secrets.get("NOTES_ADA_EXAMPLE_COM_KEY"), "k-ada");
  assert.deepEqual(made.readersOf.get("NOTES_ADA_EXAMPLE_COM_KEY"), [
    "notes-worker",
  ]);
  // The account's own key, as for any key: connect alone reads it.
  const own = [...made.secrets.entries()].find(
    ([name, value]) => value === "k-ada" && name.startsWith("NOTES_KEY_")
  );
  assert.ok(own, "the account keeps its own key");
  assert.deepEqual(made.readersOf.get(own[0]), []);
  const entry = listed.services.find(({ id }) => id === "notes");
  assert.deepEqual(entry?.declared, {
    kind: "key",
    owner: "running",
    readers: "owner",
  });
  assert.equal(entry?.owner, undefined, "no worker named on the row");
  const row = rowOf(
    listed,
    [
      {
        ...ACCOUNT,
        account: account.account,
        identity: account.identity,
        service: "notes",
        services: ["notes"],
      },
    ],
    "notes"
  );
  assert.deepEqual(suiteLook(row), { status: "connected" });
});

/** An account as the page reads it, for drawing a row. */
const ACCOUNT = {
  account: "main",
  connected_at: "2026-12-19T12:00:00.000Z",
  default: true,
  identity: { id: "x", name: "x" },
  labels: [],
  scopes: [],
  service: "x",
  services: ["x"],
  sign_in_url: "https://engine.example.com/connect#x",
  status: "connected" as const,
};

test("a copy nobody in iii reads says Kept and what the key can see, never Connected, before and after a check", async () => {
  provider.keys.set("k-dns", { email: "unused@example.com", id: "u-dns" });
  const { made, run, within } = world(declarationsOf(DNS_ENTRY));
  const exit = await run(
    Effect.gen(function* kept() {
      yield* registerDeclared;
      const account = yield* linkNewKeyLive
        .handler({ key: "k-dns", service: "dns" })
        .pipe(Effect.flatMap(asAccount));
      const before = yield* listServicesLive.handler({});
      const checked = yield* checkAccountLive.handler({
        account: account.account,
        service: "dns",
      });
      const after = yield* listServicesLive.handler({});
      return { account, after, before, checked };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { account, after, before, checked } = exit.value;
  // Its name is the first zone it sees, never the token's id.
  assert.equal(account.identity.name, "example.com");
  assert.equal(account.identity.id, "zone-1");
  assert.equal(made.secrets.get("DNS_API_TOKEN"), "k-dns");
  assert.deepEqual(made.readersOf.get("DNS_API_TOKEN"), []);
  for (const [listed, shown] of [
    [before, account],
    [after, checked],
  ] as const) {
    const row = rowOf(
      listed,
      [{ ...ACCOUNT, ...shown, default: true, services: ["dns"] }],
      "dns"
    );
    const look = suiteLook(row);
    assert.notEqual(look.status, "connected");
    assert.equal(look.label, "Kept · can see example.com");
    const [only] = row.accounts;
    assert.ok(only);
    assert.deepEqual(accountLook(row, only), {
      label: "Kept",
      status: "disconnected",
    });
    assert.deepEqual(declaredLines(row), [
      "Kept on this server, for use outside iii.",
    ]);
  }
  // A failed check says so in plain words, as for any key.
  const failed = rowOf(
    after,
    [
      {
        ...ACCOUNT,
        ...checked,
        reason:
          "DNS provider refused the key (HTTP 401). Check it was copied whole.",
        services: ["dns"],
        status: "needs_sign_in",
      },
    ],
    "dns"
  );
  assert.deepEqual(suiteLook(failed), {
    label: "Needs sign-in",
    status: "error",
  });
});

test("a key given once keeps no account and is never checked: only its copy, and when it was given", async () => {
  const { made, run, within } = world(declarationsOf(EXIT_ENTRY));
  const calls = provider.apiCalls.length;
  const exit = await run(
    Effect.gen(function* given() {
      yield* registerDeclared;
      const answer = yield* linkNewKeyLive.handler({
        key: "tskey-once",
        service: "home-exit-node",
      });
      return { answer, listed: yield* listServicesLive.handler({}) };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answer, listed } = exit.value;
  assert.ok("given_at" in answer);
  assert.equal(made.secrets.get("TS_AUTH_KEY"), "tskey-once");
  assert.deepEqual(made.readersOf.get("TS_AUTH_KEY"), ["tailscale"]);
  // Nothing else holds it, and the service was never asked.
  assert.deepEqual(
    [...made.secrets.entries()].filter(([, value]) => value === "tskey-once"),
    [["TS_AUTH_KEY", "tskey-once"]]
  );
  assert.equal(provider.apiCalls.length, calls);
  assert.deepEqual(made.records("connect.accounts"), []);
  const row = rowOf(listed, [], "home-exit-node");
  assert.equal(row.declared?.givenAt, answer.given_at);
  const day = new Date(answer.given_at).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
  });
  assert.deepEqual(declaredLines(row), [`Given to Home exit node on ${day}.`]);
  assert.deepEqual(suiteLook(row), { label: "Given", status: "disconnected" });
});

test("while its owner is not running the row says Can't check, a key can still be pasted, and it never says Connected", async () => {
  provider.keys.set("k-bob", { email: "bob@example.com", id: "u-bob" });
  const { made, run, within } = world(declarationsOf(NOTES_ENTRY), ["connect"]);
  const exit = await run(
    Effect.gen(function* stopped() {
      yield* registerDeclared;
      const account = yield* linkNewKeyLive
        .handler({ key: "k-bob", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      return { account, listed: yield* listServicesLive.handler({}) };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { account, listed } = exit.value;
  assert.equal(made.secrets.get("NOTES_BOB_EXAMPLE_COM_KEY"), "k-bob");
  const row = rowOf(
    listed,
    [{ ...ACCOUNT, ...account, services: ["notes"] }],
    "notes"
  );
  assert.equal(row.declared?.owner, "not_running");
  assert.deepEqual(suiteLook(row), {
    label: "Can't check",
    status: "disconnected",
  });
  const [only] = row.accounts;
  assert.ok(only);
  assert.deepEqual(accountLook(row, only), {
    label: "Can't check",
    status: "disconnected",
  });
  assert.deepEqual(declaredLines(row), [
    "Notes isn't running on the server right now.",
  ]);
});

test("the owner runs only at the declared version, when the engine says one", () => {
  const [taken] = judge([{ ...NOTES_ENTRY, version: "2.0.0" }]);
  assert.ok(taken?.entry && taken.id !== null && taken.owner !== null);
  const entry = {
    ...taken,
    entry: taken.entry,
    id: taken.id,
    owner: taken.owner,
  };
  const at = (version: string | null | undefined) =>
    ownerState(
      entry,
      Option.some([
        version === undefined
          ? { name: "notes-worker", status: "connected" }
          : { name: "notes-worker", status: "connected", version },
      ])
    );
  assert.equal(at("1.0.0"), "not_running");
  assert.equal(at("2.0.0"), "running");
  assert.equal(at(null), "running");
  assert.equal(at(undefined), "running");
  assert.equal(ownerState(entry, Option.none()), "unknown");
});

test("a secret connect did not write under the copy's name is kept elsewhere: a paste is refused until the person says replace", async () => {
  provider.keys.set("k-cy", { email: "cy@example.com", id: "u-cy" });
  const declarations = declarationsOf({
    ...NOTES_ENTRY,
    store_as: { readers: ["notes-worker"], secret: "NOTES_SHARED_KEY" },
  });
  const { made, run, within } = world(declarations);
  made.secrets.set("NOTES_SHARED_KEY", "someone-elses");
  const exit = await run(
    Effect.gen(function* elsewhere() {
      yield* registerDeclared;
      const listed = yield* listServicesLive.handler({});
      const refused = yield* Effect.exit(
        linkNewKeyLive.handler({ key: "k-cy", service: "notes" })
      );
      const accountsAfterRefusal = made.records("connect.accounts").length;
      const replaced = yield* linkNewKeyLive.handler({
        key: "k-cy",
        replace: true,
        service: "notes",
      });
      return { accountsAfterRefusal, listed, refused, replaced };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { accountsAfterRefusal, listed, refused } = exit.value;
  const entry = listed.services.find(({ id }) => id === "notes");
  assert.equal(entry?.declared?.kept_elsewhere, true);
  const why = failure(refused);
  assert.equal(why._tag, "SignInFailed");
  assert.equal(why.said?.id, "declared.kept-elsewhere");
  assert.equal(why.reason, "A key for this is already kept on this server.");
  assert.equal(accountsAfterRefusal, 0, "nothing is kept before the confirm");
  assert.equal(made.secrets.get("NOTES_SHARED_KEY"), "k-cy");
});

test("a copy is taken back when the account goes, when the entry goes, and when its readers change", async () => {
  provider.keys.set("k-dee", { email: "dee@example.com", id: "u-dee" });
  provider.keys.set("k-eve", { email: "eve@example.com", id: "u-eve" });
  const first = declarationsOf(NOTES_ENTRY);
  const { made, run, within } = world(first);
  const exit = await run(
    Effect.gen(function* takenBack() {
      yield* registerDeclared;
      const dee = yield* linkNewKeyLive
        .handler({ key: "k-dee", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      yield* linkNewKeyLive.handler({ key: "k-eve", service: "notes" });
      const both = [...made.secrets.keys()].filter(
        (name) => name.startsWith("NOTES_") && name.endsWith("_EXAMPLE_COM_KEY")
      );
      yield* removeAccountLive.handler({
        account: dee.account,
        service: "notes",
      });
      return { both };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.both.toSorted(), [
    "NOTES_DEE_EXAMPLE_COM_KEY",
    "NOTES_EVE_EXAMPLE_COM_KEY",
  ]);
  assert.equal(made.secrets.has("NOTES_DEE_EXAMPLE_COM_KEY"), false);
  assert.equal(made.secrets.get("NOTES_EVE_EXAMPLE_COM_KEY"), "k-eve");
  // Its readers changed: the copy is written again for nobody.
  const nobody = declarationsOf({
    ...NOTES_ENTRY,
    store_as: { readers: [], secret: "NOTES_{ACCOUNT}_KEY" },
  });
  const changed = await run(
    registerDeclared.pipe(
      Effect.provideService(Declared, nobody),
      Effect.provide(running(...ALL))
    )
  );
  assert.ok(Exit.isSuccess(changed), String(changed));
  assert.equal(made.secrets.get("NOTES_EVE_EXAMPLE_COM_KEY"), "k-eve");
  assert.deepEqual(made.readersOf.get("NOTES_EVE_EXAMPLE_COM_KEY"), []);
  // The entry gone: its copy is deleted at the next start.
  const gone = await run(
    registerDeclared.pipe(
      Effect.provideService(Declared, declarationsOf()),
      Effect.provide(running(...ALL))
    )
  );
  assert.ok(Exit.isSuccess(gone), String(gone));
  assert.equal(made.secrets.has("NOTES_EVE_EXAMPLE_COM_KEY"), false);
});

test("a declared sign-in's deliver is the declaration's: copied per account to its owner when it connects, renewed, and never a question for a person", async () => {
  provider.person = { email: "ada@example.com", id: "u-1" };
  const { made, run, within } = world(
    declarationsOf({ description: slack, owner: "slack" })
  );
  const exit = await run(
    Effect.gen(function* signedIn() {
      yield* operatorClients.set("slack", {
        client_id: "slack-app",
        signs_in_at: signsInAt(slack.auth),
      });
      yield* registerDeclared;
      yield* connect(provider, "work", slack);
      yield* syncDeclared();
      const first = made.secrets.get("SLACK_WORK_USER_TOKEN");
      // The token is renewed: the copy follows at the next sync.
      provider.expireAccessToken();
      yield* checkAccountLive.handler({ account: "work", service: "slack" });
      yield* syncDeclared();
      const states = yield* deliveryStates(slack);
      return { first, states };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { first, states } = exit.value;
  assert.ok(first !== undefined && first !== "", "the copy was written");
  assert.deepEqual(made.readersOf.get("SLACK_WORK_USER_TOKEN"), ["slack"]);
  const grant = made.secrets.get(tokenName("slack", "work")) ?? "";
  assert.ok(grant.includes(made.secrets.get("SLACK_WORK_USER_TOKEN") ?? "-"));
  assert.notEqual(made.secrets.get("SLACK_WORK_USER_TOKEN"), first);
  assert.deepEqual(states, [], "no person's question for it");
});

test("connect::declared::status is a read for whoever runs the engine: internal, read-only, callable from the CLI", () => {
  const { callers, internal: hidden, readOnly } = declaredStatus;
  assert.equal(readOnly, true);
  assert.equal(hidden, true);
  assert.equal(callers, undefined);
});

test("a copy per account never writes over a key connect did not write: the paste says so, and a sign-in's copy waits", async () => {
  provider.keys.set("k-fay", { email: "fay@example.com", id: "u-fay" });
  provider.person = { email: "gus@example.com", id: "u-gus" };
  const { made, run, within } = world(
    declarationsOf(NOTES_ENTRY, { description: slack, owner: "slack" })
  );
  made.secrets.set("NOTES_FAY_EXAMPLE_COM_KEY", "someone-elses");
  made.secrets.set("SLACK_WORK_USER_TOKEN", "someone-elses-token");
  const exit = await run(
    Effect.gen(function* elsewhere() {
      yield* operatorClients.set("slack", {
        client_id: "slack-app",
        signs_in_at: signsInAt(slack.auth),
      });
      yield* registerDeclared;
      const pasted = yield* Effect.exit(
        linkNewKeyLive.handler({ key: "k-fay", service: "notes" })
      );
      yield* connect(provider, "work", slack);
      yield* syncDeclared();
      return { listed: yield* listServicesLive.handler({}), pasted };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const why = failure(exit.value.pasted);
  assert.ok(why._tag === "SignInFailed");
  assert.equal(why.said?.id, "declared.kept-elsewhere");
  assert.equal(made.secrets.get("NOTES_FAY_EXAMPLE_COM_KEY"), "someone-elses");
  assert.equal(
    made.secrets.get("SLACK_WORK_USER_TOKEN"),
    "someone-elses-token"
  );
  const shown = exit.value.listed.services.find(({ id }) => id === "slack");
  assert.equal(shown?.declared?.kept_elsewhere, true);
});
