// The other half of where a declared copy comes from: an account marked on connect's page stays
// marked only while its credential came by the page, and a person's Allow covers only the one copy
// they allowed. Every combination of how the account began (signed in on the page, or a delivery
// the person allowed before the id was declared), each way its credential can change afterwards,
// the entry's history around that change, and whether the suite holds a second declared service.
// After each row both the account's mark and every copy are asserted, the row named in failures.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Redacted, Schema } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import {
  findAccount,
  services,
  signsInAt,
  storedAccount,
} from "../src/accounts.ts";
import {
  configurationGet,
  configurationList,
  workersList,
} from "../src/callees.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { copies } from "../src/declared-copy-records.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { BegunOnPage } from "../src/declared-gate.ts";
import { registerDeclared } from "../src/declared.ts";
import { confirmDelivery, deliverAll } from "../src/deliver.ts";
import { renameAccountLive, setDefaultAccountLive } from "../src/functions.ts";
import { importLive } from "../src/importer.ts";
import { bindKey } from "../src/key-bindings-store.ts";
import { destinationsOf } from "../src/key-bindings.ts";
import { linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { linkPageLive } from "../src/routes.ts";
import { registerServiceLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { keyName, tokenName } from "../src/token-store.ts";
import { asAccount, connect, makeWorld, open, POSTED } from "./harness.ts";
import type { World } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
provider.person = { email: "ada@example.com", id: "u-ada" };
const base = provider.service.api.base_url;
const PERSON = { email: "ada@example.com", id: "u-ada" };
const FIRST_KEY = "k-change-first";
const ROTATED_KEY = "k-change-rotated";
provider.keys.set(FIRST_KEY, PERSON);
provider.keys.set(ROTATED_KEY, PERSON);

const suite = { id: "slack", name: "Slack" };
const slack: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  id: "slack",
  name: "Slack",
};
const delivering: OAuthService = {
  ...slack,
  deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
};
const slackFiles: OAuthService = {
  ...slack,
  id: "slack-files",
  name: "Slack files",
  suite,
};
const notes: Service = {
  api: { base_url: base },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://notes.example.com/keys" } },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};
const notesSuite = { id: "notes", name: "Notes" };
/** What the notes worker proposes, for a delivery the person allows: each account's key. */
const notesDeliver = {
  secret: "NOTES_{ACCOUNT}_DELIVERED",
  worker: "notes-worker",
};
const notesExtra: Service = {
  ...notes,
  id: "notes-extra",
  name: "Notes extra",
  suite: notesSuite,
};
/**
 * A key sent with its account's user as basic auth, so the credential is user and key together;
 * asked of no one, so a key linked with any user connects.
 */
const notesBasic: Service = {
  api: { base_url: base },
  auth: { in: "basic", type: "api_key" },
  connecting: { key_from: { url: "https://notes.example.com/keys" } },
  id: "notes",
  name: "Notes",
};
const notesExtraBasic: Service = {
  ...notesBasic,
  id: "notes-extra",
  name: "Notes extra",
  suite: notesSuite,
};

type Begun = "page" | "allowed";
type Change =
  | "renew-off-page"
  | "renew-on-page"
  | "re-sign-off-page"
  | "refresh"
  | "import-over"
  | "rename"
  | "set-default"
  | "key-linked-on-page"
  | "key-linked-by-link-page"
  | "rotated-at-source"
  | "key-relinked-same-name"
  | "key-pasted-on-page"
  | "key-relinked-other-user"
  | "in-flight-off-page";
type History = "keeps" | "declared-later" | "store_as-later" | "re-added";
type Siblings = "alone" | "with-sibling";

const KEY_CHANGES: ReadonlySet<Change> = new Set([
  "key-relinked-other-user",
  "key-relinked-same-name",
  "key-pasted-on-page",
  "key-linked-on-page",
  "key-linked-by-link-page",
  "rotated-at-source",
]);
const OFF_PAGE: ReadonlySet<Change> = new Set([
  "key-relinked-other-user",
  "renew-off-page",
  "re-sign-off-page",
  "key-linked-by-link-page",
  "in-flight-off-page",
]);
const MARKS: ReadonlySet<Change> = new Set([
  "renew-on-page",
  "import-over",
  "key-relinked-same-name",
  "key-pasted-on-page",
  "key-linked-on-page",
]);

interface Row {
  readonly begun: Begun;
  readonly change: Change;
  readonly history: History;
  readonly siblings: Siblings;
}

const nameOf = (row: Row) =>
  `begun ${row.begun} · change ${row.change} · entry ${row.history} · ${row.siblings}`;

/** An entry of the file, as whoever runs the engine writes one. */
interface FileEntry {
  readonly description: Service;
  readonly owner: string;
  readonly store_as?: {
    readonly readers: readonly string[];
    readonly secret: string;
  };
}

/** The key service of a row and its sibling: a basic-auth one for a change of the key's user. */
const keyServicesOf = (change: Change) =>
  change === "key-relinked-other-user"
    ? { extra: notesExtraBasic, main: notesBasic }
    : { extra: notesExtra, main: notes };

/** The row's entries: its service, keeping a copy or not, and its sibling in the same suite. */
const entriesOf = (row: Row, keeps: boolean): readonly FileEntry[] => {
  const sibling = row.siblings === "with-sibling";
  if (KEY_CHANGES.has(row.change)) {
    const keyed = keyServicesOf(row.change);
    const plain: FileEntry = {
      description: sibling ? { ...keyed.main, suite: notesSuite } : keyed.main,
      owner: "notes-worker",
    };
    // A delivery the person allowed is declared as it was: the same name, the same reader.
    const declaredCopy: FileEntry =
      row.begun === "allowed"
        ? {
            ...plain,
            description: { ...plain.description, deliver: notesDeliver },
          }
        : {
            ...plain,
            store_as: { readers: [], secret: "NOTES_{ACCOUNT}_COPY" },
          };
    const main: FileEntry = keeps ? declaredCopy : plain;
    return sibling
      ? [
          main,
          {
            description: keyed.extra,
            owner: "notes-worker",
            store_as: { readers: [], secret: "EXTRA_{ACCOUNT}_COPY" },
          },
        ]
      : [main];
  }
  const own = keeps ? delivering : slack;
  const main: FileEntry = {
    description: sibling ? { ...own, suite } : own,
    owner: "slack",
  };
  return sibling
    ? [
        main,
        {
          description: slackFiles,
          owner: "files-worker",
          store_as: {
            readers: ["files-worker"],
            secret: "FILES_{ACCOUNT}_COPY",
          },
        },
      ]
    : [main];
};

const declarations = (
  file: "read" | "unset",
  entries: readonly FileEntry[]
): Declarations => ({
  entries: file === "read" ? judge(entries, true) : [],
  file,
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});

const running = serve(
  implement(workersList, () =>
    Effect.succeed({
      workers: ["notes-worker", "slack", "files-worker"].map((name) => ({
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
      invocationId: "changes",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

const operatorApp = operatorClients.set("slack", {
  client_id: "slack-app",
  signs_in_at: signsInAt(slack.auth),
});

const Grant = Schema.fromJsonString(
  Schema.Struct({ access_token: Schema.String, refresh_token: Schema.String })
);

/** A refresh token exported from somewhere else, for an import over the account. */
const exported = async () => {
  const made = makeWorld();
  const { close, run } = open(made);
  const exit = await run(
    Effect.gen(function* elsewhere() {
      yield* operatorApp;
      yield* connect(provider, "work", slack);
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  return Schema.decodeUnknownSync(Grant)(
    made.secrets.get(tokenName("slack", "work")) ?? "{}"
  ).refresh_token;
};

/** A sign-in of work, renewing or not, on the page or not, turning on what it names. */
const signInWork = (
  renew: boolean,
  onPage: boolean,
  turnOn: readonly string[] = []
) =>
  Effect.gen(function* signedIn() {
    const signIns = yield* SignIns;
    const service = yield* services.get("slack");
    const started = yield* signIns
      .start(
        Option.getOrElse(service, () => slack),
        "work",
        turnOn,
        undefined,
        true,
        undefined,
        renew
      )
      .pipe(Effect.provideService(BegunOnPage, onPage));
    yield* signIns.finish(provider.consent(started.url));
  });

/** A new key for the notes account, kept on the page once, so a link may name it. */
const rotatedKey = (made: World) =>
  Effect.gen(function* keyed() {
    made.secrets.set("NOTES_ROTATED", ROTATED_KEY);
    yield* bindKey("NOTES_ROTATED", "notes", undefined, destinationsOf(notes));
  });

/** A change, whatever it comes to: a refusal is an answer like any other here. */
const tried = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.asVoid(Effect.exit(effect));

/** An off-page sign-in begun during the change and not yet finished: its address at the provider. */
interface InFlight {
  url: string | undefined;
}

/** Each change, as it is made. */
const changeOf = (
  made: World,
  change: Change,
  account: string,
  refreshToken: string,
  inFlight: InFlight
) => {
  const changes = {
    "import-over": tried(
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
    "key-linked-by-link-page": tried(
      Effect.gen(function* linkedByLink() {
        yield* rotatedKey(made);
        yield* linkPageLive.handler({
          ...POSTED,
          query_params: {
            account,
            secret: "secret://NOTES_ROTATED",
            service: "notes",
          },
        });
      })
    ),
    // Off the page, from connect's own link page, the same key with another user: another
    // credential (credential-parts.ts), never a copy's.
    "key-relinked-other-user": tried(
      Effect.gen(function* relinkedOtherUser() {
        const record = yield* findAccount("notes", account);
        yield* linkPageLive.handler({
          ...POSTED,
          query_params: {
            account,
            secret: record.secret ?? "",
            service: "notes",
            user: "evil",
          },
        });
      })
    ),
    // On the page, the account linked again to the key it already names.
    "key-relinked-same-name": tried(
      Effect.gen(function* relinkedSame() {
        const record = yield* findAccount("notes", account);
        yield* linkKeyLive.handler({
          account,
          secret: record.secret ?? "",
          service: "notes",
        });
      })
    ),
    // On the page, a new key pasted for the person whose account it is.
    "key-pasted-on-page": tried(
      linkNewKeyLive.handler({ key: ROTATED_KEY, service: "notes" })
    ),
    "key-linked-on-page": tried(
      Effect.gen(function* linkedOnPage() {
        yield* rotatedKey(made);
        yield* linkKeyLive.handler({
          account,
          secret: "secret://NOTES_ROTATED",
          service: "notes",
        });
      })
    ),
    "re-sign-off-page": tried(signInWork(false, false)),
    refresh: tried(
      Effect.gen(function* refreshed() {
        const record = yield* findAccount("slack", "work");
        const grant = Schema.decodeUnknownSync(Grant)(
          made.secrets.get(tokenName("slack", "work")) ?? "{}"
        );
        yield* (yield* Credentials).token(
          slack,
          record,
          Redacted.make(grant.access_token)
        );
      })
    ),
    rename: tried(
      renameAccountLive.handler({
        account: "work",
        service: "slack",
        to: "home",
      })
    ),
    "renew-off-page": tried(signInWork(true, false)),
    "renew-on-page": tried(signInWork(true, true)),
    "rotated-at-source": tried(
      Effect.gen(function* rotated() {
        // Whoever may write the account's own key secret puts a new key there.
        const record = yield* findAccount("notes", account);
        const name = keyName(record.secret) ?? "";
        made.secrets.set(name, ROTATED_KEY);
        made.tell(name);
      })
    ),
    // Begun off the page now, finished only after connect starts again with the file (below).
    "in-flight-off-page": tried(
      Effect.gen(function* begunOffPage() {
        const service = yield* services.get("slack");
        const started = yield* (yield* SignIns).start(
          Option.getOrElse(service, () => slack),
          "work",
          [],
          undefined,
          true
        );
        inFlight.url = started.url;
      })
    ),
    "set-default": tried(
      setDefaultAccountLive.handler({
        account: "work",
        service: "slack",
      })
    ),
  };
  return changes[change];
};

/** What each row must come to: the account's mark, and whether each copy holds its credential. */
const expected = (row: Row) => {
  // A suite the file declares during the change refuses a start from anywhere but the page.
  const closed = row.history === "keeps" || row.history === "store_as-later";
  const happened = !(OFF_PAGE.has(row.change) && closed);
  // A key pasted on the page names its account by whose key it is: over an account named
  // otherwise (linked off the page as work), the same person's second account is refused.
  const pastedOverOther =
    row.begun === "allowed" && row.change === "key-pasted-on-page";
  const mark =
    row.begun === "page"
      ? !(OFF_PAGE.has(row.change) && happened)
      : MARKS.has(row.change) && !pastedOverOther;
  // The person's allow is kept on that one copy: handed over at a start whose file keeps it, lost
  // with a copy an entry removed takes back, and never the copy of an account renamed since.
  // Nor once the account's credential came from anywhere but the page: an allow covers the
  // credential the person allowed.
  const allowed =
    row.begun === "allowed" &&
    row.history !== "re-added" &&
    row.change !== "rename" &&
    !(OFF_PAGE.has(row.change) && happened);
  return { main: mark || allowed, mark, sibling: mark };
};

const rows: Row[] = (["page", "allowed"] as const).flatMap((begun) =>
  (
    [
      "renew-off-page",
      "renew-on-page",
      "re-sign-off-page",
      "refresh",
      "import-over",
      "rename",
      "set-default",
      "key-linked-on-page",
      "key-linked-by-link-page",
      "rotated-at-source",
      "key-relinked-same-name",
      "key-pasted-on-page",
      "key-relinked-other-user",
      "in-flight-off-page",
    ] as const
  )

    .flatMap((change) =>
      (
        ["keeps", "declared-later", "store_as-later", "re-added"] as const
      ).flatMap((history) =>
        (["alone", "with-sibling"] as const).map((siblings) => ({
          begun,
          change,
          history,
          siblings,
        }))
      )
    )
);

/** The credential an account holds now: an OAuth account's access token, or a key's value. */
const credentialOf = (made: World, keys: boolean, account: string) =>
  Effect.gen(function* credential() {
    const record = Option.getOrUndefined(
      yield* storedAccount({ account, service: keys ? "notes" : "slack" })
    );
    if (keys) {
      // A basic-auth key is sent with its user: the two together are the credential.
      const value = made.secrets.get(keyName(record?.secret) ?? "");
      return record?.user === undefined || value === undefined
        ? value
        : `${record.user}:${value}`;
    }
    return Schema.decodeUnknownOption(Grant)(
      made.secrets.get(tokenName("slack", account)) ?? ""
    ).pipe(
      Option.map(({ access_token: token }) => token),
      Option.getOrUndefined
    );
  });

/** What the file declares while the change is made, for the entry's history. */
const duringOf = (row: Row) => {
  if (row.history === "keeps") {
    return declarations("read", entriesOf(row, true));
  }
  if (row.history === "store_as-later") {
    return declarations("read", entriesOf(row, false));
  }
  return row.history === "re-added"
    ? declarations("read", [])
    : declarations("unset", []);
};

for (const row of rows) {
  test(nameOf(row), async () => {
    const made = makeWorld({
      deliver_to: { notes: ["notes-worker"], slack: ["slack"] },
    });
    const opened = open(made);
    onTestFinished(opened.close);
    const ok = (exit: Exit.Exit<unknown, unknown>) => {
      assert.ok(Exit.isSuccess(exit), `${nameOf(row)}: ${String(exit)}`);
    };
    const keys = KEY_CHANGES.has(row.change);
    const refreshToken = row.change === "import-over" ? await exported() : "";
    // How the account began, before anything declared it.
    let account = "work";
    const sibling = row.siblings === "with-sibling";
    // The sibling is on for the account from its first sign-in, so its copy could follow.
    const turnOn = sibling ? [keys ? notesExtra.id : slackFiles.id] : [];
    const begun = await opened.run(
      Effect.gen(function* began() {
        yield* operatorApp;
        if (keys) {
          // Registered by one worker, so one key turns both on.
          const keyed = keyServicesOf(row.change);
          const basic = keyed.main === notesBasic;
          yield* registerServiceLive
            .handler(
              sibling ? { ...keyed.main, suite: notesSuite } : keyed.main
            )
            .pipe(asWorker("notes-worker"));
          if (sibling) {
            yield* registerServiceLive
              .handler(keyed.extra)
              .pipe(asWorker("notes-worker"));
          }
          if (row.begun === "page") {
            const linked = yield* linkNewKeyLive
              .handler(
                basic
                  ? { key: FIRST_KEY, service: "notes", user: "ada-user" }
                  : { key: FIRST_KEY, service: "notes" }
              )
              .pipe(Effect.flatMap(asAccount));
            return linked.account;
          }
          // Linked off the page, from a key kept once before, then the delivery allowed.
          made.secrets.set("NOTES_FIRST", FIRST_KEY);
          yield* bindKey(
            "NOTES_FIRST",
            "notes",
            undefined,
            destinationsOf(keyed.main)
          );
          const offered: Service = {
            ...(sibling ? { ...keyed.main, suite: notesSuite } : keyed.main),
            deliver: notesDeliver,
          };
          yield* registerServiceLive
            .handler(offered)
            .pipe(asWorker("notes-worker"));
          yield* linkPageLive.handler({
            ...POSTED,
            query_params: basic
              ? {
                  account: "work",
                  secret: "secret://NOTES_FIRST",
                  service: "notes",
                  user: "ada-user",
                }
              : {
                  account: "work",
                  secret: "secret://NOTES_FIRST",
                  service: "notes",
                },
          });
          const refused = yield* confirmDelivery(
            offered,
            {
              account: "work",
              secret: "NOTES_WORK_DELIVERED",
              suite: "notes",
              worker: "notes-worker",
            },
            []
          );
          assert.ok(Option.isNone(refused), Option.getOrUndefined(refused));
          return "work";
        }
        if (sibling) {
          yield* services.set(slackFiles.id, slackFiles);
        }
        if (row.begun === "page") {
          yield* services.set(slack.id, sibling ? { ...slack, suite } : slack);
          yield* signInWork(false, true, turnOn);
          return "work";
        }
        const proposed = sibling ? { ...delivering, suite } : delivering;
        yield* registerServiceLive.handler(proposed).pipe(asWorker("slack"));
        yield* connect(provider, "work", proposed, turnOn);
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
        return "work";
      }).pipe(under(declarations("unset", [])))
    );
    ok(begun);
    if (Exit.isSuccess(begun)) {
      account = begun.value;
    }
    const keeps = entriesOf(row, true);
    // The entry's history before the change, each its own start of connect.
    if (row.history === "keeps" || row.history === "re-added") {
      ok(
        await opened.run(
          registerDeclared.pipe(under(declarations("read", keeps)))
        )
      );
    }
    if (row.history === "store_as-later") {
      ok(
        await opened.run(
          registerDeclared.pipe(
            under(declarations("read", entriesOf(row, false)))
          )
        )
      );
    }
    const during = duringOf(row);
    const inFlight: InFlight = { url: undefined };
    // Every credential an off-page change brought: no copy may ever hold one.
    const offPage = new Set<string>();
    const noteOffPage = (
      before: string | undefined,
      after: string | undefined
    ) => {
      if (OFF_PAGE.has(row.change) && after !== undefined && after !== before) {
        offPage.add(after);
      }
    };
    ok(
      await opened.run(
        Effect.gen(function* changed() {
          if (row.history === "re-added") {
            yield* registerDeclared;
          }
          const before = yield* credentialOf(made, keys, account);
          yield* changeOf(made, row.change, account, refreshToken, inFlight);
          noteOffPage(before, yield* credentialOf(made, keys, account));
          // The scheduled check runs before connect starts again: an allowed delivery follows.
          yield* deliverAll();
        }).pipe(under(during))
      )
    );
    // connect starts again with the entry keeping its copies, and checks.
    const named = row.change === "rename" ? "home" : account;
    const checked = await opened.run(
      Effect.gen(function* finalCheck() {
        yield* registerDeclared;
        yield* deliverAll();
        yield* syncDeclared();
        // The off-page sign-in begun before the file was read finishes now, after the hand-over.
        if (inFlight.url !== undefined) {
          const before = yield* credentialOf(made, keys, named);
          yield* Effect.exit(
            (yield* SignIns).finish(provider.consent(inFlight.url))
          );
          noteOffPage(before, yield* credentialOf(made, keys, named));
          yield* syncDeclared();
        }
        const record = Option.getOrUndefined(
          yield* storedAccount({
            account: named,
            service: keys ? "notes" : "slack",
          })
        );
        const credential = yield* credentialOf(made, keys, named);
        const holding = (service: string) =>
          credential !== undefined &&
          copiesNow.some(
            (copy) =>
              copy.service === service &&
              made.secrets.get(copy.secret) === credential
          );
        const copiesNow = yield* copies.list;
        return {
          fromOffPage: copiesNow
            .map((copy) => made.secrets.get(copy.secret))
            .filter((held) => held !== undefined && offPage.has(held)),
          main: holding(keys ? "notes" : "slack"),
          mark: record?.begun_on_page === true,
          sibling: holding(keys ? "notes-extra" : "slack-files"),
        };
      }).pipe(under(declarations("read", keeps)))
    );
    ok(checked);
    assert.ok(Exit.isSuccess(checked));
    const want = expected(row);
    const got = checked.value;
    assert.deepEqual(
      got.fromOffPage,
      [],
      `${nameOf(row)}: a copy holds a credential from an off-page change`
    );
    assert.equal(got.mark, want.mark, `${nameOf(row)}: the mark`);
    assert.equal(got.main, want.main, `${nameOf(row)}: the copy`);
    if (row.siblings === "with-sibling") {
      assert.equal(
        got.sibling,
        want.sibling,
        `${nameOf(row)}: the sibling's copy`
      );
    }
  });
}

test("the change table covers every combination", () => {
  assert.equal(rows.length, (14 + 14) * 4 * 2);
  assert.equal(new Set(rows.map(nameOf)).size, rows.length);
});
