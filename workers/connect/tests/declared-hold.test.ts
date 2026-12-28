// What a declared service must never do to what it does not own: a secret connect did not write is
// never written, given other readers, taken as connect's or deleted without the person's consent,
// the same value or not; a delivery a person allowed before is handed over or refuses the entry,
// never deleted; every id the file names is closed to workers; copy names never collide; a
// consent is bound to one copy's name and used once; and an owner a declaration set goes with it.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Redacted } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { publicAddress } from "../src/addresses.ts";
import { workersList } from "../src/callees.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { copies } from "../src/declared-copy-records.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { consented } from "../src/declared-gate.ts";
import {
  declaredStatusLive,
  registerDeclared,
  replaceConsentLive,
} from "../src/declared.ts";
import { deliverAll } from "../src/deliver.ts";
import { deliveries } from "../src/delivery-records.ts";
import { checkBasics } from "../src/delivery-rules.ts";
import { fingerprintOf } from "../src/delivery-secrets.ts";
import { removeAccountLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { recordedOwnerOf } from "../src/service-owners.ts";
import { registerServiceLive } from "../src/services.ts";
import { TokenStore } from "../src/token-store.ts";
import { asAccount, makeWorld, open } from "./harness.ts";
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

const NOTES_ENTRY = {
  description: notes,
  owner: "notes-worker",
  store_as: { readers: ["notes-worker"], secret: "NOTES_{ACCOUNT}_COPY" },
};

/** The declarations, with CONNECT_DECLARED_LOOPBACK on: the stand-in service is on this machine. */
const declarationsOf = (...entries: readonly unknown[]): Declarations => ({
  entries: judge(entries, true),
  file: "read",
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});

const running = serve(
  implement(workersList, () =>
    Effect.succeed({
      workers: ["notes-worker", "connect", "slack"].map((name) => ({
        name,
        status: "connected",
      })),
    })
  )
);

/** Runs `effect` with these declarations, on the engine stand-in with its workers running. */
const declared =
  (declarations: Declarations) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(Declared, declarations),
      Effect.provide(running)
    );

/** The world, the operator letting notes hand its key to its worker (CONNECT_DELIVER_TO). */
const world = () => {
  const made = makeWorld({ deliver_to: { notes: ["notes-worker"] } });
  const opened = open(made);
  onTestFinished(opened.close);
  return { made, run: opened.run };
};

/** Call as this worker, as the engine names a caller. */
const asWorker =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::services::register",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

/** A key someone else keeps, for a reader of their own. */
const keptBySomeoneElse = (
  made: ReturnType<typeof makeWorld>,
  name: string,
  value: string
) => {
  made.secrets.set(name, value);
  made.readersOf.set(name, ["notes-worker", "system-unit"]);
};

test("a key someone else keeps under a single copy's name, the very key pasted, is not taken: readers and value stay", async () => {
  provider.keys.set("k-sam", { email: "sam@example.com", id: "u-sam" });
  const { made, run } = world();
  keptBySomeoneElse(made, "NOTES_SHARED_KEY", "k-sam");
  const exit = await run(
    Effect.gen(function* pasted() {
      yield* registerDeclared;
      return yield* Effect.exit(
        linkNewKeyLive.handler({ key: "k-sam", service: "notes" })
      );
    }).pipe(
      declared(
        declarationsOf({
          ...NOTES_ENTRY,
          store_as: { readers: ["notes-worker"], secret: "NOTES_SHARED_KEY" },
        })
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.isFailure(exit.value));
  assert.deepEqual(made.readersOf.get("NOTES_SHARED_KEY"), [
    "notes-worker",
    "system-unit",
  ]);
  assert.equal(made.secrets.get("NOTES_SHARED_KEY"), "k-sam");
});

test("a key someone else keeps under an account's copy name, the very key, is neither re-readered nor deleted with the account", async () => {
  provider.keys.set("k-sid", { email: "sid@example.com", id: "u-sid" });
  const { made, run } = world();
  keptBySomeoneElse(made, "NOTES_SID_EXAMPLE_COM_COPY", "k-sid");
  const exit = await run(
    Effect.gen(function* pasted() {
      yield* registerDeclared;
      const refused = yield* Effect.exit(
        linkNewKeyLive.handler({ key: "k-sid", service: "notes" })
      );
      // The account was linked; the copy waits on the key kept elsewhere.
      yield* removeAccountLive.handler({
        account: "sid-example-com",
        service: "notes",
      });
      return refused;
    }).pipe(declared(declarationsOf(NOTES_ENTRY)))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.isFailure(exit.value));
  assert.deepEqual(made.readersOf.get("NOTES_SID_EXAMPLE_COM_COPY"), [
    "notes-worker",
    "system-unit",
  ]);
  assert.equal(made.secrets.get("NOTES_SID_EXAMPLE_COM_COPY"), "k-sid");
});

test("a key someone else keeps at a newly declared name, the very key, is left alone at start and when the account goes", async () => {
  provider.keys.set("k-dns", { email: "zone@example.com", id: "u-dns" });
  const { made, run } = world();
  const before = await run(
    Effect.gen(function* linked() {
      yield* registerServiceLive.handler(notes).pipe(asWorker("notes-worker"));
      return yield* linkNewKeyLive
        .handler({ key: "k-dns", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
    }).pipe(declared(declarationsOf()))
  );
  assert.ok(Exit.isSuccess(before), String(before));
  made.secrets.set("DNS_API_TOKEN", "k-dns");
  made.readersOf.set("DNS_API_TOKEN", ["system-unit"]);
  const after = await run(
    Effect.gen(function* started() {
      yield* registerDeclared;
      const readers = made.readersOf.get("DNS_API_TOKEN");
      yield* removeAccountLive.handler({
        account: before.value.account,
        service: "notes",
      });
      return readers;
    }).pipe(
      declared(
        declarationsOf({
          description: notes,
          owner: "connect",
          store_as: { readers: [], secret: "DNS_API_TOKEN" },
        })
      )
    )
  );
  assert.ok(Exit.isSuccess(after), String(after));
  assert.deepEqual(after.value, ["system-unit"]);
  assert.equal(made.secrets.get("DNS_API_TOKEN"), "k-dns");
});

/** A service whose description proposes a delivery, as a worker registers it. */
const delivered: Service = {
  ...notes,
  deliver: { secret: "NOTES_DELIVERED", worker: "notes-worker" },
};

/** A delivery a person allowed before anything was declared: its secret and its record. */
const allowedBefore = (made: ReturnType<typeof makeWorld>, secret: string) =>
  Effect.gen(function* allowed() {
    yield* registerServiceLive
      .handler({ ...delivered, deliver: { secret, worker: "notes-worker" } })
      .pipe(asWorker("notes-worker"));
    const account = yield* linkNewKeyLive
      .handler({ key: "k-pat", service: "notes" })
      .pipe(Effect.flatMap(asAccount));
    const store = yield* TokenStore;
    yield* store.write(secret, Redacted.make("k-pat"), Option.none(), [
      "notes-worker",
    ]);
    yield* deliveries.set("notes", {
      account: account.account,
      bindings: [],
      // A person allows an account that is there, never one connected later.
      confirmed_at: account.connected_at,
      key: "notes",
      secret,
      service: "notes",
      suite: "notes",
      worker: "notes-worker",
      written: yield* fingerprintOf(Redacted.make("k-pat")),
    });
    assert.equal(made.secrets.get(secret), "k-pat");
  });

test("a delivery allowed before the declaration, at its very name and reader, is handed over and never deleted", async () => {
  provider.keys.set("k-pat", { email: "pat@example.com", id: "u-pat" });
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* handed() {
      yield* allowedBefore(made, "NOTES_DELIVERED").pipe(
        declared(declarationsOf())
      );
      yield* Effect.gen(function* declaredNow() {
        yield* registerDeclared;
        // The scheduled check: deliveries first, then the declared copies.
        yield* deliverAll();
        const afterCheck = made.secrets.get("NOTES_DELIVERED");
        yield* syncDeclared();
        assert.equal(afterCheck, "k-pat", "the check deleted nothing");
        return yield* declaredStatusLive.handler({});
      }).pipe(
        declared(
          declarationsOf({ description: delivered, owner: "notes-worker" })
        )
      );
      return yield* deliveries.list;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, [], "the delivery changed hands");
  assert.equal(made.secrets.get("NOTES_DELIVERED"), "k-pat");
});

test("a delivery allowed before the declaration somewhere else refuses the entry, and stays as it was", async () => {
  provider.keys.set("k-pat", { email: "pat@example.com", id: "u-pat" });
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* refused() {
      yield* allowedBefore(made, "NOTES_OLD_NAME").pipe(
        declared(declarationsOf())
      );
      const status = yield* Effect.gen(function* declaredNow() {
        yield* registerDeclared;
        yield* deliverAll();
        return yield* declaredStatusLive.handler({});
      }).pipe(
        declared(
          declarationsOf({ description: delivered, owner: "notes-worker" })
        )
      );
      return { kept: yield* deliveries.list, status };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status.services[0]?.reason, "delivery_elsewhere");
  assert.equal(exit.value.kept.length, 1);
  assert.equal(made.secrets.get("NOTES_OLD_NAME"), "k-pat");
});

test("an id the file names is closed to workers even when its entry was refused", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* closed() {
      yield* registerDeclared;
      return yield* Effect.exit(
        registerServiceLive
          // check-public: allow-next-line a private range, the old rule's gap the test closes
          .handler({ ...notes, api: { base_url: "https://10.0.0.6" } })
          .pipe(asWorker("intruder"))
      );
    }).pipe(
      declared(
        declarationsOf({
          ...NOTES_ENTRY,
          // check-public: allow-next-line a private range the judge refuses
          description: { ...notes, api: { base_url: "https://10.0.0.5" } },
        })
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.isFailure(exit.value), "the worker's registration is refused");
});

/** An entry of its own, its copy under `secret`. */
const other = (id: string, secret: string) => ({
  description: { ...notes, id, name: id },
  owner: "notes-worker",
  store_as: { readers: [], secret },
});

test("copy names never collide: with each other, with connect's own names, or with a delivery", async () => {
  assert.deepEqual(
    judge(
      [
        other("first", "SHARED_NAME"),
        other("second", "SHARED_NAME"),
        other("third", "NOTES_{ACCOUNT}_COPY"),
        other("fourth", "NOTES_{ACCOUNT}_ONE_COPY"),
        other("fifth", "NOTES_X_COPY"),
        other("sixth", "INPUT__NOTES"),
        other("seventh", "MCP_SERVER_CLIENT_{ACCOUNT}_TOKEN"),
        other("eighth", "SLACK_{ACCOUNT}_BOT_TOKEN"),
        other("ninth", "SLACK_{ACCOUNT}_USER_TOKEN"),
        other("tenth", "shared_name"),
        other("eleventh", "SLACK_CLIENT_SECRET"),
        other("twelfth", "NOTES_MAIN_KEY"),
        other("thirteenth", "Connect.x"),
        other("fourteenth", "input__x"),
        other("fifteenth", "NOTES_{ACCOUNT}"),
        other("sixteenth", "TEAM_{ACCOUNT}_KEY"),
        other("seventeenth", "NOTES_KEY_0A1B2C3D"),
        other("eighteenth", "INPUTFOR__MY_OWN"),
      ],
      true
    ).map(({ reason }) => reason ?? "taken"),
    [
      "taken",
      "name_overlaps",
      "taken",
      "name_overlaps",
      "name_overlaps",
      "name_reserved",
      "name_reserved",
      "taken",
      "taken",
      "name_overlaps",
      "name_reserved",
      "name_reserved",
      "name_reserved",
      "name_reserved",
      "name_reserved",
      "name_reserved",
      "name_reserved",
      "name_reserved",
    ]
  );
  // Another service's delivery under a name the copy could be refuses the entry at start; and a
  // delivery a person would allow later at a declared name is refused.
  provider.keys.set("k-pat", { email: "pat@example.com", id: "u-pat" });
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* names() {
      yield* allowedBefore(made, "TEAM_MAIN_COPY").pipe(
        declared(declarationsOf())
      );
      const entry = {
        description: { ...notes, id: "team", name: "Team" },
        owner: "notes-worker",
        store_as: { readers: [], secret: "TEAM_{ACCOUNT}_COPY" },
      };
      return yield* Effect.gen(function* declaredNow() {
        yield* registerDeclared;
        const status = yield* declaredStatusLive.handler({});
        // The delivery there keeps its name: the entry refused holds none.
        const kept = yield* checkBasics("notes", {
          account: "main",
          secret: "TEAM_MAIN_COPY",
          suite: "notes",
          worker: "notes-worker",
        });
        return { kept, status };
      }).pipe(declared(declarationsOf(entry)));
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status.services[0]?.reason, "name_delivered");
  assert.ok(Option.isNone(exit.value.kept));
  // Nothing was deleted on the way.
  assert.equal(made.secrets.get("TEAM_MAIN_COPY"), "k-pat");
});

test("a person's delivery is refused at a name a declared copy could be", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* later() {
      yield* registerDeclared;
      return yield* checkBasics("other", {
        account: "work",
        secret: "NOTES_WORK_COPY",
        suite: "other",
        worker: "notes-worker",
      });
    }).pipe(declared(declarationsOf(NOTES_ENTRY)))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isSome(exit.value));
  assert.match(exit.value.value, /declared copy/u);
});

/** Slack's shape, a copy per account, with a key someone else keeps at both accounts' names. */
const slack: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
  id: "slack",
  name: "Slack",
};

test("a consent is for one account's copy, once: it neither replaces another account's key nor counts twice", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* bound() {
      yield* registerDeclared;
      const { consent } = yield* replaceConsentLive.handler({
        account: "work",
        service: "slack",
      });
      // Presented for the account home: not that name's, and used up whatever it answered.
      const forHome = yield* consented(slack, "home", consent);
      const forWorkAfter = yield* consented(slack, "work", consent);
      const fresh = yield* replaceConsentLive.handler({
        account: "work",
        service: "slack",
      });
      const forWork = yield* consented(slack, "work", fresh.consent);
      const again = yield* consented(slack, "work", fresh.consent);
      const forged = yield* consented(
        slack,
        "work",
        "a-consent-connect-never-gave-0001"
      );
      return { again, forHome, forWork, forWorkAfter, forged };
    }).pipe(declared(declarationsOf({ description: slack, owner: "slack" })))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    again: undefined,
    forHome: undefined,
    forWork: "SLACK_WORK_USER_TOKEN",
    forWorkAfter: undefined,
    forged: undefined,
  });
});

test("the address rule refuses a name in a URL, IPv6's discard prefix, and trailing dots", () => {
  assert.equal(publicAddress("https://user@example.com/", false), false);
  assert.equal(publicAddress("https://user:pw@example.com/", false), false);
  // check-public: allow-next-line IPv6 discard prefix, which the test needs refused
  assert.equal(publicAddress("https://[100::1]/", false), false);
  // check-public: allow-next-line this machine behind trailing dots, which the test needs refused
  assert.equal(publicAddress("https://localhost../", false), false);
  assert.equal(publicAddress("https://example.com/", false), true);
});

test("an owner a declaration set goes when the file no longer names its entry", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* released() {
      yield* registerDeclared.pipe(declared(declarationsOf(NOTES_ENTRY)));
      const whileDeclared = yield* recordedOwnerOf("notes");
      yield* registerDeclared.pipe(declared(declarationsOf()));
      return { after: yield* recordedOwnerOf("notes"), whileDeclared };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.whileDeclared, Option.some("notes-worker"));
  assert.deepEqual(exit.value.after, Option.none());
});

test("a copy connect wrote that someone has since overwritten is not deleted when its account goes", async () => {
  provider.keys.set("k-ann", { email: "ann@example.com", id: "u-ann" });
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* overwritten() {
      yield* registerDeclared;
      const account = yield* linkNewKeyLive
        .handler({ key: "k-ann", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      const written = made.secrets.get("NOTES_ANN_EXAMPLE_COM_COPY");
      made.secrets.set("NOTES_ANN_EXAMPLE_COM_COPY", "someone-elses-now");
      yield* removeAccountLive.handler({
        account: account.account,
        service: "notes",
      });
      return written;
    }).pipe(declared(declarationsOf(NOTES_ENTRY)))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value, "k-ann");
  assert.equal(
    made.secrets.get("NOTES_ANN_EXAMPLE_COM_COPY"),
    "someone-elses-now"
  );
});

test("a hand-over onto a copy that already remembers a name it left keeps that name until its delete is confirmed", async () => {
  provider.keys.set("k-pat", { email: "pat@example.com", id: "u-pat" });
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* handedOntoLeftovers() {
      yield* registerDeclared;
      const account = yield* linkNewKeyLive
        .handler({ key: "k-pat", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      // A copy this one moved away from, still holding what connect wrote there.
      const store = yield* TokenStore;
      yield* store.write("NOTES_OLD", Redacted.make("k-pat"), Option.none());
      const written = yield* fingerprintOf(Redacted.make("k-pat"));
      const marked = yield* copies.modify("notes", (copy) =>
        Option.some({
          ...copy,
          leaving: [{ secret: "NOTES_OLD", written }],
        })
      );
      assert.ok(
        Option.isSome(marked),
        "the copy record is there to remember it"
      );
      yield* deliveries.set("notes", {
        account: account.account,
        bindings: [],
        confirmed_at: "2026-12-01T00:00:00.000Z",
        key: "notes",
        secret: "NOTES_DELIVERED",
        service: "notes",
        suite: "notes",
        worker: "notes-worker",
        written,
      });
      yield* syncDeclared();
      return yield* copies.get("notes");
    }).pipe(
      declared(
        declarationsOf({ description: delivered, owner: "notes-worker" })
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  // Either its delete went through, or the name is still remembered: never left behind forgotten.
  const remembered = Option.match(exit.value, {
    onNone: () => false,
    onSome: (copy) =>
      (copy.leaving ?? []).some((left) => left.secret === "NOTES_OLD"),
  });
  assert.ok(!made.secrets.has("NOTES_OLD") || remembered);
});

test("a delivery of a declared id that appears later is never deleted by the check: it changes hands", async () => {
  provider.keys.set("k-pat", { email: "pat@example.com", id: "u-pat" });
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* later() {
      yield* registerDeclared;
      const account = yield* linkNewKeyLive
        .handler({ key: "k-pat", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      yield* deliveries.set("notes", {
        account: account.account,
        bindings: [],
        confirmed_at: "2026-12-01T00:00:00.000Z",
        key: "notes",
        secret: "NOTES_DELIVERED",
        service: "notes",
        suite: "notes",
        worker: "notes-worker",
        written: yield* fingerprintOf(Redacted.make("k-pat")),
      });
      yield* deliverAll();
      const afterCheck = made.secrets.get("NOTES_DELIVERED");
      yield* syncDeclared();
      return { afterCheck, left: yield* deliveries.list };
    }).pipe(
      declared(
        declarationsOf({ description: delivered, owner: "notes-worker" })
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.afterCheck, "k-pat");
  assert.deepEqual(exit.value.left, []);
  assert.equal(made.secrets.get("NOTES_DELIVERED"), "k-pat");
});
