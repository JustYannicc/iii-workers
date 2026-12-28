// A copy's name with {PLACE} has a number connect gives the account, so what an account is called
// never decides whether the worker's settings name its secret. Each account keeps its number, a
// removed one's is given again, and copies kept under the accounts' names move over by themselves.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import type { Layer, Schema } from "effect";
import { implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { memoryState, stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { signsInAt } from "../src/accounts.ts";
import { workersList } from "../src/callees.ts";
import { attemptEnded } from "../src/contracts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { BegunOnPage, consented } from "../src/declared-gate.ts";
import {
  declaredStatusLive,
  registerDeclared,
  replaceConsentLive,
} from "../src/declared.ts";
import {
  listAccountsLive,
  removeAccountLive,
  renameAccountLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { callbackPageLive } from "../src/routes.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

type Connect = Layer.Success<ReturnType<typeof makeWorld>["layer"]>;

const provider = await startProvider();
for (const name of ["ada", "bo", "cy"]) {
  provider.keys.set(`k-${name}`, {
    email: `${name}@example.com`,
    id: `u-${name}`,
  });
}

const notes: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://notes.example.com/keys" } },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};
const entryAs = (secret: string) => ({
  description: notes,
  owner: "notes-worker",
  store_as: { readers: ["notes-worker"], secret },
});

const readOf = (...entries: readonly unknown[]): Declarations => ({
  entries: judge(entries, true),
  file: "read",
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});
/** Slack's shape: an OAuth sign-in with an app whoever runs the engine gives. */
const slack: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  id: "slack",
  name: "Slack",
};
/** The name a yes to replace what is kept for this account is for, once it is used. */
const consentFor = (account: string) =>
  replaceConsentLive
    .handler({ account, service: "slack" })
    .pipe(Effect.flatMap(({ consent }) => consented(slack, account, consent)));

const signIns = SignIns.use((all) => Effect.succeed(all));
const begins = (account: string, replaces?: string, onPage = true) =>
  signIns.pipe(
    Effect.flatMap((all) =>
      all.start(slack, account, [], undefined, true, undefined, false, replaces)
    ),
    Effect.provideService(BegunOnPage, onPage)
  );
const ends = (url: string, id: string) =>
  signIns.pipe(
    Effect.flatMap((all) => {
      provider.person = { email: `${id}@example.com`, id };
      return all.finish(provider.consent(url));
    })
  );
const slackApp = operatorClients.set("slack", {
  client_id: "slack-app",
  signs_in_at: signsInAt(slack.auth),
});
const SLACK = readOf({
  ...entryAs("SLACK_{PLACE}_USER_TOKEN"),
  description: slack,
});

const NUMBERED = readOf(entryAs("NOTES_{PLACE}_TOKEN"));
const NAMED = readOf(entryAs("NOTES_{ACCOUNT}_TOKEN"));

const running = serve(
  implement(workersList, () =>
    Effect.succeed({ workers: [{ name: "notes-worker", status: "connected" }] })
  ),
  // No page is open to ask how a sign-in ended.
  implement(attemptEnded, Effect.succeed)
);

/** Where connect keeps the numbers. */
const PLACES = "connect.declared-places";

const world = (intercept?: Parameters<typeof makeWorld>[1]) => {
  const state = memoryState();
  const made = makeWorld({}, intercept, state);
  let opened = open(made);
  onTestFinished(async () => {
    await opened.close();
  });
  /** Connect starts anew: what it held in memory alone is gone. */
  const restart = async () => {
    await opened.close();
    opened = open(made);
  };
  /** Connect started with these declarations, and what is done then. */
  const started = async (
    declarations: Declarations,
    then: Effect.Effect<unknown, unknown, Connect | IIIWorker>
  ) => {
    const exit = await opened.run(
      registerDeclared.pipe(
        Effect.andThen(then),
        Effect.provideService(Declared, declarations),
        Effect.provide(running)
      )
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  };
  /** The copies the worker can read, by name. */
  const copied = () =>
    Object.fromEntries(
      [...made.secrets].filter(([name]) => /^NOTES_.+_TOKEN$/u.test(name))
    );
  /** Writes a number's record as something else than connect in this world would. */
  const places = (number: number, value: Schema.Json) =>
    state(stateSet.id, {
      key: `notes:${number}`,
      scope: PLACES,
      value,
    });
  return { copied, made, places, restart, started };
};

const pastes = (name: string) =>
  linkNewKeyLive.handler({ key: `k-${name}`, service: "notes" });
const removes = (name: string) =>
  removeAccountLive.handler({
    account: `${name}-example-com`,
    service: "notes",
  });

test("each account's copy has a number that no name decides, keeps it, and gives it back when it goes", async () => {
  const { copied, made, started } = world();
  await started(
    NUMBERED,
    Effect.gen(function* numbers() {
      yield* pastes("bo");
      yield* pastes("ada");
      const both = { NOTES_1_TOKEN: "k-bo", NOTES_2_TOKEN: "k-ada" };
      assert.deepEqual(copied(), both);
      assert.deepEqual(made.readersOf.get("NOTES_1_TOKEN"), ["notes-worker"]);
      yield* renameAccountLive.handler({
        account: "bo-example-com",
        service: "notes",
        to: "Work",
      });
      yield* syncDeclared();
      assert.deepEqual(copied(), both);
      yield* removes("bo");
      yield* syncDeclared();
      assert.deepEqual(copied(), { NOTES_2_TOKEN: "k-ada" });
      yield* pastes("cy");
      assert.deepEqual(copied(), {
        NOTES_1_TOKEN: "k-cy",
        NOTES_2_TOKEN: "k-ada",
      });
    })
  );
});

test("a number stays taken while a removed account's copy cannot be deleted", async () => {
  const { copied, made, started } = world();
  await started(
    NUMBERED,
    Effect.gen(function* stuck() {
      yield* pastes("ada");
      made.refuseRemoves.add("NOTES_1_TOKEN");
      yield* Effect.exit(removes("ada"));
      yield* pastes("bo");
      assert.deepEqual(copied(), {
        NOTES_1_TOKEN: "k-ada",
        NOTES_2_TOKEN: "k-bo",
      });
    })
  );
});

test("a removed account leaves nothing of itself with its number, also when its entry goes with it", async () => {
  const { made, started } = world();
  const kept = () => JSON.stringify(made.records(PLACES));
  await started(NUMBERED, Effect.andThen(pastes("ada"), pastes("bo")));
  assert.match(kept(), /ada-example-com.*bo-example-com/u);
  await started(NUMBERED, Effect.andThen(removes("ada"), syncDeclared()));
  assert.doesNotMatch(kept(), /ada/u);
  await started(readOf(), Effect.andThen(removes("bo"), syncDeclared()));
  assert.doesNotMatch(kept(), /bo/u);
});

test("sign-ins at the same time get a number each, and a list gives none", async () => {
  const { copied, made, started } = world();
  await started(NAMED, pastes("ada"));
  made.refuseWrites.add("NOTES_1_TOKEN");
  await started(
    NUMBERED,
    Effect.gen(function* listing() {
      made.lose(PLACES);
      yield* listServicesLive.handler({});
      yield* listAccountsLive.handler({});
      assert.deepEqual(made.records(PLACES), []);
      made.refuseWrites.clear();
      yield* Effect.all([pastes("bo"), pastes("cy")], {
        concurrency: "unbounded",
      });
      yield* syncDeclared();
    })
  );
  assert.deepEqual(Object.keys(copied()).toSorted(), [
    "NOTES_1_TOKEN",
    "NOTES_2_TOKEN",
    "NOTES_3_TOKEN",
  ]);
  assert.deepEqual(new Set(Object.values(copied())).size, 3);
});

test("a number another connect gives at the same moment is not given twice", async () => {
  let isFirst = true;
  const { copied, places, started } = world(({ payload }, proceed) => {
    if (isFirst && JSON.stringify(payload).includes('"key":"notes:1"')) {
      isFirst = false;
      places(1, { account: "dee", place: 1, service: "notes", suite: "notes" });
    }
    return proceed;
  });
  await started(NUMBERED, pastes("ada"));
  assert.deepEqual(copied(), { NOTES_2_TOKEN: "k-ada" });
});

test("a number whose record no longer reads goes to nobody else", async () => {
  const { copied, places, started } = world();
  await started(NUMBERED, pastes("ada"));
  places(1, "broken");
  await started(NUMBERED, pastes("bo"));
  // Ada's copy moves on, and what a worker reads under 1 is never another's.
  assert.deepEqual(copied(), { NOTES_2_TOKEN: "k-ada", NOTES_3_TOKEN: "k-bo" });
});

test("copies kept under the accounts' names move to their numbers, the old one gone only once the new one is there", async () => {
  const { copied, made, started } = world();
  const named = { NOTES_ADA_EXAMPLE_COM_TOKEN: "k-ada" };
  await started(NAMED, pastes("ada"));
  assert.deepEqual(copied(), named);
  made.refuseWrites.add("NOTES_1_TOKEN");
  await started(NUMBERED, Effect.void);
  assert.deepEqual(copied(), named);
  made.refuseWrites.clear();
  await started(NUMBERED, Effect.void);
  assert.deepEqual(copied(), { NOTES_1_TOKEN: "k-ada" });
  // The way back, and forth again.
  await started(NAMED, Effect.void);
  assert.deepEqual(copied(), named);
  await started(NUMBERED, pastes("bo"));
  assert.deepEqual(copied(), { NOTES_1_TOKEN: "k-ada", NOTES_2_TOKEN: "k-bo" });
});

test("an entry that was away gives each account the number it had", async () => {
  const { copied, started } = world();
  await started(
    NUMBERED,
    Effect.andThen(pastes("ada"), pastes("bo")).pipe(
      Effect.andThen(removes("ada"))
    )
  );
  assert.deepEqual(copied(), { NOTES_2_TOKEN: "k-bo" });
  await started(readOf(), syncDeclared());
  assert.deepEqual(copied(), {});
  await started(NUMBERED, Effect.void);
  assert.deepEqual(copied(), { NOTES_2_TOKEN: "k-bo" });
});

test("a key somebody else keeps under a number is left alone", async () => {
  const { copied, made, started } = world();
  made.secrets.set("NOTES_1_TOKEN", "theirs");
  await started(NUMBERED, Effect.exit(pastes("ada")));
  assert.deepEqual(copied(), { NOTES_1_TOKEN: "theirs" });
});

test.each(["another account signs in", "an account without a number is there"])(
  "a yes to replace the key under one number replaces none under another, when %s meanwhile",
  async (what) => {
    const { made, started } = world();
    made.secrets.set("SLACK_1_USER_TOKEN", "theirs-1");
    made.secrets.set("SLACK_2_USER_TOKEN", "theirs-2");
    const isShifted = what === "another account signs in";
    await started(
      readOf(),
      Effect.gen(function* before() {
        yield* slackApp;
        if (!isShifted) {
          // From before the service was declared: it writes no copy, so it has no number yet.
          yield* registerServiceLive.handler(slack);
          yield* ends((yield* begins("zed", undefined, false)).url, "zed");
        }
      })
    );
    await started(
      SLACK,
      Effect.gen(function* shifting() {
        const asked = yield* consentFor("work");
        const work = yield* begins("work", asked);
        if (isShifted) {
          yield* ends((yield* begins("home")).url, "home");
        }
        yield* ends(work.url, "work");
      })
    );
    assert.equal(made.secrets.get("SLACK_1_USER_TOKEN"), "theirs-1");
    assert.equal(made.secrets.get("SLACK_2_USER_TOKEN"), "theirs-2");
  }
);

test.each([
  ["replaces the key under its number", undefined],
  ["replaces none once the number is another account's", "home"],
] as const)(
  "after a restart a yes given before it still %s",
  async (_what, between) => {
    const { made, restart, started } = world();
    made.secrets.set("SLACK_1_USER_TOKEN", "theirs-1");
    made.secrets.set("SLACK_2_USER_TOKEN", "theirs-2");
    let url = "";
    await started(
      SLACK,
      Effect.gen(function* begun() {
        yield* slackApp;
        const work = yield* begins("work", yield* consentFor("work"));
        ({ url } = work);
        if (between !== undefined) {
          yield* ends((yield* begins(between)).url, between);
        }
      })
    );
    await restart();
    await started(
      SLACK,
      Effect.suspend(() => {
        provider.person = { email: "work@example.com", id: "work" };
        // The provider sends the person back: only that finds a sign-in from before a restart.
        return callbackPageLive.handler({
          headers: {},
          query_params: provider.consent(url),
        });
      })
    );
    const isReplaced = made.secrets.get("SLACK_1_USER_TOKEN") !== "theirs-1";
    assert.equal(isReplaced, between === undefined);
    assert.equal(made.secrets.get("SLACK_2_USER_TOKEN"), "theirs-2");
  }
);

test("a name takes one of the two placeholders, and a key given once neither", async () => {
  const { started } = world();
  const { identity: _identity, ...nobodys } = notes;
  const once = {
    ...entryAs("NOTES_{PLACE}_TOKEN"),
    description: { ...nobodys, id: "once", name: "Once" },
    kind: "one_time",
  };
  const second = {
    ...entryAs("NOTES_{PLACE}_TOKEN"),
    description: { ...notes, id: "second", name: "Second" },
  };
  await started(
    readOf(
      entryAs("NOTES_{ACCOUNT}_{PLACE}_TOKEN"),
      once,
      entryAs("NOTES_{ACCOUNT}_TOKEN"),
      second
    ),
    Effect.gen(function* refused() {
      const { services } = yield* declaredStatusLive.handler({});
      assert.deepEqual(
        services.map(({ outcome, reason }) => reason ?? outcome),
        [
          "entry_unreadable",
          "one_time_per_account",
          "accepted",
          "name_overlaps",
        ]
      );
    })
  );
});
