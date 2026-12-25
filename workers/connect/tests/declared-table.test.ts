// A declared copy holds a credential only when that credential's sign-in or key began on connect's
// page: every combination of the file (read, unreadable, unset), connect's registration of it
// (before or after the start), the entry's history (keeps a copy, keeps none, removed, re-added,
// store_as added later, declared only after the start) and how the start began (an attempt's link, a bare form, connect's own
// link page, a sign-in in iii's browser, a pasted key, an import, a delivery the person allowed
// and its three near misses). Each row is its own test, named for its row.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Schema } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import {
  accountsOf,
  findService,
  services,
  signsInAt,
} from "../src/accounts.ts";
import {
  configurationGet,
  configurationList,
  workersList,
} from "../src/callees.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { copies } from "../src/declared-copy-records.ts";
import { Declared, judge, NOTHING_DECLARED } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { BegunOnPage } from "../src/declared-gate.ts";
import { registerDeclared } from "../src/declared.ts";
import { confirmDelivery, deliverAll } from "../src/deliver.ts";
import { signInLive } from "../src/functions.ts";
import { importLive } from "../src/importer.ts";
import { bindKey } from "../src/key-bindings-store.ts";
import { destinationsOf } from "../src/key-bindings.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { linkPageLive, startPageLive } from "../src/routes.ts";
import { registerServiceLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import { connect, makeWorld, open, POSTED, PUBLIC_URL } from "./harness.ts";
import type { World } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
provider.person = { email: "ada@example.com", id: "u-ada" };
const base = provider.service.api.base_url;

const SLACK_DELIVERED = "SLACK_WORK_USER_TOKEN";
const NOTES_KEY = "k-table-notes";
provider.keys.set(NOTES_KEY, { email: "ada@example.com", id: "u-ada" });
/** The same person's key before it was replaced. */
const NOTES_KEY_BEFORE = "k-table-notes-before";
provider.keys.set(NOTES_KEY_BEFORE, { email: "ada@example.com", id: "u-ada" });

/** Slack's shape, with no copy of its own: an OAuth sign-in with the operator's app. */
const slackBare: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  id: "slack",
  name: "Slack",
};
/** As the slack worker registers it: it proposes delivering each account's token. */
const slackDelivering = (secret: string): OAuthService => ({
  ...slackBare,
  deliver: { secret, worker: "slack" },
});

const notes: Service = {
  api: { base_url: base },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://notes.example.com/keys" } },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};

type FileKind = "read" | "unreadable" | "unset";
type Registration = "before" | "after";
type EntryKind =
  | "keeps"
  | "none"
  | "removed"
  | "re-added"
  | "store_as-later"
  | "declared-later";
type Start =
  | "attempt-link"
  | "bare-forged"
  | "connect-link"
  | "sign-in-here"
  | "key-paste"
  | "key-replace"
  | "key-replace-by-link"
  | "import"
  | "allowed-delivery"
  | "offer-unanswered"
  | "allow-other-name"
  | "account-remade";

const FILES: readonly FileKind[] = ["read", "unreadable", "unset"];
const REGISTRATIONS: readonly Registration[] = ["before", "after"];
const ENTRIES: readonly EntryKind[] = [
  "keeps",
  "none",
  "removed",
  "re-added",
  "store_as-later",
  "declared-later",
];
const STARTS: readonly Start[] = [
  "attempt-link",
  "bare-forged",
  "connect-link",
  "sign-in-here",
  "key-paste",
  "key-replace",
  "key-replace-by-link",
  "import",
  "allowed-delivery",
  "offer-unanswered",
  "allow-other-name",
  "account-remade",
];

/** The starts that began on connect's page: the person was there, or allowed it there. */
const ON_PAGE: ReadonlySet<Start> = new Set([
  "attempt-link",
  "sign-in-here",
  "key-paste",
  "key-replace",
  "import",
  "allowed-delivery",
]);

/** The starts that are a delivery the person was offered before the id was declared. */
const DELIVERIES: ReadonlySet<Start> = new Set([
  "allowed-delivery",
  "offer-unanswered",
  "allow-other-name",
  "account-remade",
]);

const KEYS: ReadonlySet<Start> = new Set([
  "connect-link",
  "key-paste",
  "key-replace",
  "key-replace-by-link",
]);

interface Row {
  readonly file: FileKind;
  readonly registration: Registration;
  readonly entry: EntryKind;
  readonly start: Start;
}

const nameOf = (row: Row) =>
  `file ${row.file} · registered ${row.registration} the start · entry ${row.entry} · start ${row.start}`;

/** An entry of the file, as whoever runs the engine writes one. */
interface FileEntry {
  readonly description: Service;
  readonly owner: string;
  readonly store_as?: {
    readonly readers: readonly string[];
    readonly secret: string;
  };
}

/** The entry for the row's service, keeping a copy or not. */
const entryFor = (row: Row, keeps: boolean): FileEntry => {
  if (KEYS.has(row.start)) {
    return keeps
      ? {
          description: notes,
          owner: "notes-worker",
          store_as: { readers: [], secret: "NOTES_{ACCOUNT}_COPY" },
        }
      : { description: notes, owner: "notes-worker" };
  }
  if (DELIVERIES.has(row.start)) {
    // The declaration says what the person allowed: the slack worker reads each account's token.
    return keeps
      ? {
          description: slackDelivering("SLACK_{ACCOUNT}_USER_TOKEN"),
          owner: "slack",
        }
      : { description: slackBare, owner: "slack" };
  }
  return keeps
    ? {
        description: slackBare,
        owner: "slack",
        store_as: { readers: ["slack"], secret: "SLACK_{ACCOUNT}_COPY" },
      }
    : { description: slackBare, owner: "slack" };
};

/** The declarations of one start of connect: a fresh record of what it registered. */
const declarations = (
  file: FileKind,
  entries: readonly FileEntry[]
): Declarations => {
  if (file === "unset") {
    return {
      ...NOTHING_DECLARED,
      outcomes: new Map(),
      suiteRefused: new Map(),
      workerRefused: new Set(),
    };
  }
  return {
    entries: file === "read" ? judge(entries, true) : [],
    file,
    loopback: true,
    outcomes: new Map(),
    suiteRefused: new Map(),
    workerRefused: new Set(),
  };
};

// The owners run, and the engine's settings hold nothing that reads a delivered secret.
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
  (given: Declarations) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(Declared, given),
      Effect.provide(running)
    );

const asWorker =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::services::register",
      invocationId: "table",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

const operatorApp = operatorClients.set("slack", {
  client_id: "slack-app",
  signs_in_at: signsInAt(slackBare.auth),
});

/** An export from somewhere else: a refresh token issued to the operator's app. */
const exported = async () => {
  const made = makeWorld();
  const { close, run } = open(made);
  const exit = await run(
    Effect.gen(function* elsewhere() {
      yield* operatorApp;
      yield* connect(provider, "work", slackBare);
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  return Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ refresh_token: Schema.String }))
  )(made.secrets.get(tokenName("slack", "work")) ?? "{}").refresh_token;
};

/** The token an OAuth account holds now. */
const accessOf = (made: World) =>
  Schema.decodeUnknownOption(
    Schema.fromJsonString(Schema.Struct({ access_token: Schema.String }))
  )(made.secrets.get(tokenName("slack", "work")) ?? "").pipe(
    Option.map(({ access_token: token }) => token),
    Option.getOrUndefined
  );

/** Before any declaration: the slack worker's proposal, an account, and what the person did. */
const offered = (made: World, start: Start) =>
  Effect.gen(function* offeredFirst() {
    yield* operatorApp;
    const proposed = slackDelivering(
      start === "allow-other-name"
        ? "SLACK_{ACCOUNT}_OTHER"
        : "SLACK_{ACCOUNT}_USER_TOKEN"
    );
    yield* registerServiceLive.handler(proposed).pipe(asWorker("slack"));
    yield* connect(provider, "work", proposed);
    if (start === "offer-unanswered") {
      return;
    }
    const refused = yield* confirmDelivery(
      proposed,
      {
        account: "work",
        secret:
          start === "allow-other-name" ? "SLACK_WORK_OTHER" : SLACK_DELIVERED,
        suite: "slack",
        worker: "slack",
      },
      []
    );
    assert.ok(Option.isNone(refused), Option.getOrUndefined(refused));
    if (start === "account-remade") {
      // The account removed behind the delivery's back, and made again under the same name.
      made.changeAccount("slack", "work", () => {});
      yield* connect(provider, "work", proposed);
    }
  });

/** A sign-in's consent at the provider, when connect sent the browser there. */
const finishAt = (page: {
  readonly status_code: number;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}) =>
  Effect.gen(function* finished() {
    if (page.status_code === 302) {
      yield* (yield* SignIns).finish(
        provider.consent(page.headers?.location ?? "")
      );
    }
  });

/** A start, whatever it comes to: a refusal is an answer like any other here. */
const tried = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.asVoid(Effect.exit(effect));

/** Each start, as it begins. */
const startsOf = (made: World, refreshToken: string) => ({
  "account-remade": Effect.void,
  "allow-other-name": Effect.void,
  // What the person did was before anything was declared (offered): nothing starts now.
  "allowed-delivery": Effect.void,
  "attempt-link": tried(
    Effect.gen(function* attemptLink() {
      const { url } = yield* signInLive.handler({
        account: "work",
        service: "slack",
      });
      const link = new URL(url).searchParams;
      const attempt = link.get("attempt");
      // Where no declaration closed the suite, the link is connect's plain one: its page's button.
      yield* finishAt(
        yield* startPageLive.handler(
          attempt === null
            ? { ...POSTED, query_params: Object.fromEntries(link) }
            : { headers: {}, query_params: { attempt, go: "1" } }
        )
      );
    })
  ),
  "bare-forged": tried(
    Effect.gen(function* bareForged() {
      yield* finishAt(
        yield* startPageLive.handler({
          ...POSTED,
          query_params: { account: "work", service: "slack" },
        })
      );
    })
  ),
  "connect-link": tried(
    Effect.gen(function* connectLink() {
      // A key given on the page once before, kept under its own name: connect's link page may
      // link it again, from anywhere.
      made.secrets.set("GIVEN_NOTES_KEY", NOTES_KEY);
      yield* bindKey(
        "GIVEN_NOTES_KEY",
        "notes",
        undefined,
        destinationsOf(notes)
      );
      yield* linkPageLive.handler({
        ...POSTED,
        query_params: {
          account: "work",
          secret: "secret://GIVEN_NOTES_KEY",
          service: "notes",
        },
      });
    })
  ),
  import: tried(
    Effect.gen(function* imported() {
      made.secrets.set("IMPORT_SLACK_WORK", refreshToken);
      yield* importLive.handler({
        account: "work",
        client_id: "slack-app",
        refresh_token: "secret://IMPORT_SLACK_WORK",
        service: "slack",
      });
    })
  ),
  "key-paste": tried(
    linkNewKeyLive.handler({ key: NOTES_KEY, service: "notes" })
  ),
  // A marked account's key replaced on the page: Replace key sends the account, and the copy
  // follows the account's page mark (keys.ts link, pageMarkOf; declared-permission.ts permissionFor).
  "key-replace": tried(
    Effect.gen(function* keyReplace() {
      yield* tried(
        linkNewKeyLive.handler({ key: NOTES_KEY_BEFORE, service: "notes" })
      );
      const [account] = yield* accountsOf("notes");
      // No account, no key to replace: the row's start did not connect one.
      if (account === undefined) {
        return;
      }
      yield* linkNewKeyLive.handler({
        account: account.account,
        key: NOTES_KEY,
        service: "notes",
      });
    })
  ),
  // The same account's key replaced through connect's own link page instead: refused for a
  // declared suite, and where it links, it unmarks the account, so no copy holds the new key.
  "key-replace-by-link": tried(
    Effect.gen(function* keyReplaceByLink() {
      yield* tried(
        linkNewKeyLive.handler({ key: NOTES_KEY_BEFORE, service: "notes" })
      );
      const [account] = yield* accountsOf("notes");
      made.secrets.set("GIVEN_NOTES_KEY", NOTES_KEY);
      yield* bindKey(
        "GIVEN_NOTES_KEY",
        "notes",
        undefined,
        destinationsOf(notes)
      );
      yield* linkPageLive.handler({
        ...POSTED,
        query_params: {
          account: account?.account ?? "work",
          secret: "secret://GIVEN_NOTES_KEY",
          service: "notes",
        },
      });
    })
  ),
  "offer-unanswered": Effect.void,
  "sign-in-here": tried(
    Effect.gen(function* signInHere() {
      // As connect::accounts::sign-in-here begins it: on the page, at connect's own address.
      const signIns = yield* SignIns;
      const service = yield* findService("slack");
      const started = yield* signIns
        .start(service, "work", [], undefined, true, PUBLIC_URL)
        .pipe(Effect.provideService(BegunOnPage, true));
      yield* signIns.finish(provider.consent(started.url));
    })
  ),
});

/** The start itself; a refusal is an answer like any other here. */
const begin = (made: World, start: Start, refreshToken: string) =>
  Effect.gen(function* begun() {
    // Indexed by every start: one missing from the table does not type-check.
    yield* startsOf(made, refreshToken)[start];
  });

/**
 * Whether a declared copy holds the credential the start brought: a copy connect recorded for the
 * row's service, whatever account its key named, holding that very credential.
 */
const copied = (made: World, row: Row) =>
  Effect.gen(function* lookedAt() {
    const keys = KEYS.has(row.start);
    const credential = keys ? NOTES_KEY : accessOf(made);
    const service = keys ? "notes" : "slack";
    return (
      credential !== undefined &&
      (yield* copies.list).some(
        (copy) =>
          copy.service === service &&
          made.secrets.get(copy.secret) === credential
      )
    );
  });

const rows: Row[] = FILES.flatMap((file) =>
  REGISTRATIONS.flatMap((registration) =>
    ENTRIES.flatMap((entry) =>
      STARTS.map((start) => ({ entry, file, registration, start }))
    )
  )
);

/** What the file declares now, for the entry's history. */
const entriesNow = (
  entry: EntryKind,
  keeps: FileEntry,
  none: FileEntry
): readonly FileEntry[] => {
  if (entry === "none") {
    return [none];
  }
  return entry === "removed" ? [] : [keeps];
};

/**
 * What the file declares while the start runs: the entry keeping none, for store_as added later;
 * nothing at all, for an entry declared after the start; else the file as it is now.
 */
const duringOf = (row: Row, keeps: FileEntry, none: FileEntry) => {
  if (row.entry === "store_as-later") {
    return declarations("read", [none]);
  }
  return row.entry === "declared-later"
    ? declarations("unset", [])
    : declarations(row.file, entriesNow(row.entry, keeps, none));
};

/**
 * Rows where a start on the page must end in its copy: the file read, the entry keeps one now. A
 * sign-in before anything declared its suite began from a plain link, which anyone can follow, so
 * it is no start on the page: that account signs in on the page once more.
 */
const mustCopy = (row: Row) =>
  ON_PAGE.has(row.start) &&
  row.file === "read" &&
  row.registration === "after" &&
  (row.entry === "keeps" ||
    // A person's allow is kept on its copy: an entry removed takes it with its copy.
    (row.entry === "re-added" && row.start !== "allowed-delivery") ||
    row.entry === "store_as-later" ||
    (row.entry === "declared-later" && row.start !== "attempt-link"));

for (const row of rows) {
  test(nameOf(row), async () => {
    // Whoever runs the engine lets slack's own worker read a slack account's token.
    const made = makeWorld({ deliver_to: { slack: ["slack"] } });
    const opened = open(made);
    onTestFinished(opened.close);
    const ok = (exit: Exit.Exit<unknown, unknown>) => {
      assert.ok(Exit.isSuccess(exit), `${nameOf(row)}: ${String(exit)}`);
    };
    // An import's refresh token, exported for this row alone: a provider's token is used once.
    const exportedToken = row.start === "import" ? await exported() : "";
    const keeps = entryFor(row, true);
    const none = entryFor(row, false);
    // Before anything is declared: what the person was offered, and did.
    if (DELIVERIES.has(row.start)) {
      ok(
        await opened.run(
          offered(made, row.start).pipe(under(declarations("unset", [])))
        )
      );
    } else {
      // The services as their workers registered them, before anything declared them.
      ok(
        await opened.run(
          Effect.gen(function* registered() {
            yield* operatorApp;
            yield* services.set(slackBare.id, slackBare);
            yield* services.set(notes.id, notes);
          }).pipe(under(declarations("unset", [])))
        )
      );
    }
    // The entry's history, each its own start of connect.
    if (row.entry === "removed" || row.entry === "re-added") {
      ok(
        await opened.run(
          registerDeclared.pipe(under(declarations("read", [keeps])))
        )
      );
    }
    if (row.entry === "re-added") {
      ok(
        await opened.run(registerDeclared.pipe(under(declarations("read", []))))
      );
    }
    const now = declarations(row.file, entriesNow(row.entry, keeps, none));
    // The start: under the entry as it is then (keeping none, for store_as added later).
    const during = duringOf(row, keeps, none);
    ok(
      await opened.run(
        Effect.gen(function* started() {
          if (row.registration === "after") {
            yield* registerDeclared;
          }
          yield* begin(made, row.start, exportedToken);
          if (row.registration === "before") {
            yield* registerDeclared;
          }
        }).pipe(under(during))
      )
    );
    // connect starts again with the file as it is now, and checks.
    let result = false;
    let accounts = 0;
    ok(
      await opened.run(
        Effect.gen(function* checked() {
          yield* registerDeclared;
          yield* deliverAll();
          yield* syncDeclared();
          result = yield* copied(made, row);
          accounts = (yield* accountsOf(
            KEYS.has(row.start) ? "notes" : "slack"
          )).length;
        }).pipe(under(now))
      )
    );
    // Where nothing was ever declared, every start is a real one: it connects its account.
    if (
      row.file === "unset" &&
      (row.entry === "keeps" || row.entry === "none")
    ) {
      assert.ok(accounts > 0, `${nameOf(row)}: the start connected nothing`);
    }
    if (!ON_PAGE.has(row.start)) {
      assert.equal(
        result,
        false,
        `${nameOf(row)}: a copy of a start not begun on the page`
      );
    }
    if (mustCopy(row)) {
      assert.equal(
        result,
        true,
        `${nameOf(row)}: no copy of a start begun on the page`
      );
    }
  });
}

test("the table covers every combination", () => {
  assert.equal(
    rows.length,
    FILES.length * REGISTRATIONS.length * ENTRIES.length * STARTS.length
  );
  assert.equal(new Set(rows.map(nameOf)).size, rows.length);
});
