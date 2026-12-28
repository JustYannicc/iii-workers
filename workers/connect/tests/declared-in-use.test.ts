// A declared service's worker says who it acts as with the copies connect hands it (acts_as). An
// account whose id is not among them is not in use there, though its service takes the sign-in, and
// connect's own page alone is told so. Whatever keeps connect from telling leaves the row as it was.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Fiber, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  CurrentInvocation,
  defineFunction,
  implement,
  serve,
  waitFor,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { peopleAt } from "../src/acts-as.ts";
import { notifyPerson, withdrawNotice, workersList } from "../src/callees.ts";
import { retryMissedChecks } from "../src/check-recovery.ts";
import { retryChecks } from "../src/check.ts";
import { checksFinished, isServiceAccount } from "../src/contracts.ts";
import type { DeclaredEntry, Service } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { InUse } from "../src/declared-use-look.ts";
import { registerDeclared } from "../src/declared.ts";
import {
  checkAccountLive,
  listAccountsLive,
  renameAccountLive,
  setDefaultAccountLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { tellPerson } from "../src/notices.ts";
import { makeWorld, open } from "./harness.ts";
import type { WorldOptions } from "./harness.ts";
import { recordingTracer } from "./listed-world.ts";
import { startProvider } from "./provider.ts";

type Json = Schema.Json;
type Connect = Layer.Success<ReturnType<typeof makeWorld>["layer"]>;

const provider = await startProvider();
const START = Date.parse("2026-12-01T00:00:00.000Z");
const STATUS = "slack::config-status";

/** Slack's shape, with a key in place of its OAuth sign-in: the copy is then the key itself. */
const slack: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://slack.example.com/keys" } },
  id: "slack",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Slack",
};
const ACTS_AS = { people: "workspaces.*.user.user_id", read: STATUS };
const ENTRY = {
  acts_as: ACTS_AS,
  description: slack,
  owner: "slack",
  store_as: { readers: ["slack"], secret: "SLACK_{ACCOUNT}_USER_TOKEN" },
};
const { acts_as: _actsAs, ...WITHOUT } = ENTRY;

const declarationsOf = (...entries: readonly unknown[]): Declarations => ({
  entries: judge(entries, true),
  file: "read",
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});

const PEOPLE = {
  ada: { email: "ada@example.com", id: "U0ADA" },
  bo: { email: "bo@example.com", id: "U0BO" },
} as const;
const ADA = "SLACK_ADA_EXAMPLE_COM_USER_TOKEN";
const BO = "SLACK_BO_EXAMPLE_COM_USER_TOKEN";
for (const [name, person] of Object.entries(PEOPLE)) {
  provider.keys.set(`key-of-${name}`, person);
}

/** What the worker's words would give away, if any of them went further. */
const WORDS = "words-of-the-worker";

const configStatus = defineFunction({
  description: "Reports each workspace, its tokens and who each acts as.",
  id: STATUS,
  input: Schema.Struct({}),
  output: Schema.Json,
});

interface SlackState {
  /** What it answers in place of its status. */
  answers?: Json;
  fails?: boolean;
  /** It says nothing until this is there. */
  silent?: Deferred.Deferred<undefined> | undefined;
  /** Its workspaces, by the name its settings give them, each with the secret it reads. */
  workspaces: Readonly<Record<string, string>>;
}

/** A world with Slack's worker in it, which reads the secrets its own settings name. */
const slackWorld = (
  entry: Partial<DeclaredEntry> = ENTRY,
  options: WorldOptions = {},
  ...others: readonly Partial<DeclaredEntry>[]
) => {
  const called: string[] = [];
  const state: SlackState = { workspaces: { main: ADA } };
  const made = makeWorld(options, ({ functionId }, proceed) => {
    called.push(functionId);
    return proceed;
  });
  const { close, run } = open(made);
  onTestFinished(close);
  /** As Slack's worker answers: an id only for a token that works, and not ok where one fails. */
  const status = (): Json => {
    const workspaces = Object.entries(state.workspaces).map(
      ([name, secret], index) => {
        // While its service is away, no token of it works.
        const person =
          provider.meStatus === undefined
            ? provider.keys.get(made.secrets.get(secret) ?? "")
            : undefined;
        return {
          configured_tokens: ["user_token"],
          default: index === 0,
          name,
          user:
            person === undefined
              ? { error: WORDS, ok: false }
              : { ok: true, team: WORDS, user_id: person.id },
        };
      }
    );
    return { ok: workspaces.every(({ user }) => user.ok), workspaces };
  };
  const engine = serve(
    implement(configStatus, () =>
      Effect.gen(function* answering() {
        if (state.silent !== undefined) {
          yield* Deferred.await(state.silent);
        }
        return state.fails === true
          ? yield* Effect.die(new Error(WORDS))
          : (state.answers ?? status());
      })
    ),
    implement(workersList, () =>
      Effect.succeed({ workers: [{ name: "slack", status: "connected" }] })
    )
  );
  const declarations = declarationsOf(entry, ...others);
  /** Runs `scenario` once connect has registered the entry, on a clock it moves. */
  const exercise = async (
    scenario: Effect.Effect<void, unknown, Connect | IIIWorker>
  ) => {
    const exit = await run(
      Effect.gen(function* start() {
        yield* TestClock.setTime(START);
        yield* registerDeclared;
        yield* scenario;
      }).pipe(
        Effect.provideService(Declared, declarations),
        Effect.provide(Layer.merge(engine, TestClock.layer()))
      )
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  };
  /** How often the worker was asked since the last time. */
  const asked = () => {
    const count = called.filter((id) => id === STATUS).length;
    called.length = 0;
    return count;
  };
  return { asked, called, exercise, made, state };
};

/** Connects a person by their key, as the page does. */
const connects = (name: keyof typeof PEOPLE) =>
  linkNewKeyLive.handler({ key: `key-of-${name}`, service: "slack" });

const list = listAccountsLive.handler({});

/** What the list says of each account's use, by the account. */
const told = list.pipe(
  Effect.map(({ accounts }) =>
    Object.fromEntries(
      accounts
        .filter(isServiceAccount)
        .map((row) => [row.account, row.not_used_by ?? "nothing"])
    )
  )
);

const calledBy =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::accounts::list",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

/** Lets a second look that goes on come to its end, the wait before its last question included. */
const lookEnds = Effect.gen(function* ending() {
  const { looks } = yield* InUse;
  yield* TestClock.adjust("11 seconds");
  yield* waitFor("the second look to end", () => looks.size === 0);
});

/** What the list says once the look that a first list began is over. */
const toldThen = told.pipe(Effect.andThen(lookEnds), Effect.andThen(told));

const NOTHING = { "ada-example-com": "nothing" };
const UNUSED = { "ada-example-com": "slack" };

test("an account the worker acts as is in use, whatever a workspace nobody signed in to says beside it", async () => {
  const { asked, exercise, state } = slackWorld();
  // Named otherwise than the account, and the answer as a whole is not ok.
  state.workspaces = { "main-2": "SLACK_MAIN_2_USER_TOKEN", work: ADA };
  await exercise(
    Effect.gen(function* inUse() {
      yield* connects("ada");
      asked();
      assert.deepEqual(yield* told, NOTHING);
      assert.equal(asked(), 1);
      // The next page takes the same answer.
      assert.deepEqual(yield* told, NOTHING);
      assert.equal(asked(), 0);
    })
  );
});

test("an account whose copy the worker's settings do not name is told to connect's page alone, by its id and never by a name", async () => {
  const { asked, exercise, made, state } = slackWorld();
  // The workspace has the account's own title, and its secret is one nobody writes.
  state.workspaces = { Work: "SLACK_WORK_USER_TOKEN" };
  await exercise(
    Effect.gen(function* elsewhere() {
      yield* connects("ada");
      yield* renameAccountLive.handler({
        account: "ada-example-com",
        service: "slack",
        to: "Work",
      });
      assert.equal(made.secrets.get(ADA), "key-of-ada");
      asked();
      for (const other of ["harness", "slack", "gateway"]) {
        assert.deepEqual(yield* told.pipe(calledBy(other)), NOTHING, other);
      }
      assert.equal(asked(), 0);
      assert.deepEqual(yield* told.pipe(calledBy("browser:tab")), NOTHING);
      // Once before its copy was handed over again, and once after.
      assert.equal(asked(), 2);
      yield* lookEnds;
      // And once more, eleven seconds later. Only then is it said.
      assert.equal(asked(), 1);
      assert.deepEqual(yield* told.pipe(calledBy("browser:tab")), UNUSED);
      const quick = yield* listAccountsLive.handler({ delivery: false });
      assert.doesNotMatch(JSON.stringify(quick), /not_used_by/u);
      // Its settings are put right.
      state.workspaces = { Work: ADA };
      yield* TestClock.adjust("3 seconds");
      assert.deepEqual(yield* told, NOTHING);
    })
  );
});

test("a copy that is gone is handed over once more, and then it is in use", async () => {
  const { exercise, made } = slackWorld();
  await exercise(
    Effect.gen(function* handedAgain() {
      yield* connects("ada");
      made.secrets.delete(ADA);
      assert.deepEqual(yield* told, NOTHING);
      assert.equal(made.secrets.get(ADA), "key-of-ada");
      // Gone again at once: it is not handed over a second time so soon, and the settings, which are
      // right, are not blamed for it.
      made.secrets.delete(ADA);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* toldThen, NOTHING);
      assert.equal(made.secrets.has(ADA), false);
      yield* TestClock.adjust("9 minutes");
      assert.deepEqual(yield* told, NOTHING);
      assert.equal(made.secrets.get(ADA), "key-of-ada");
    })
  );
});

test.each<[string, Json]>([
  ["no workspaces", { ok: false }],
  ["no list of them", { workspaces: "none" }],
  ["an id that is none", { workspaces: [{ user: { user_id: { of: "U" } } }] }],
  ["workspaces that are none", { workspaces: ["main"] }],
  ["nothing", null],
])("an answer with %s says nothing of the account", async (_what, answers) => {
  const { exercise, state } = slackWorld();
  state.answers = answers;
  await exercise(
    Effect.gen(function* unreadable() {
      yield* connects("ada");
      assert.deepEqual(yield* told, NOTHING);
    })
  );
});

test("a worker that fails says nothing of the account, and one that never answers costs the list four seconds", async () => {
  const { asked, called, exercise, state } = slackWorld();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* cannotTell() {
      yield* connects("ada");
      state.fails = true;
      assert.deepEqual(yield* told, NOTHING);
      state.fails = false;
      const speaks = yield* Deferred.make<undefined>();
      state.silent = speaks;
      yield* TestClock.adjust("3 seconds");
      asked();
      const page = yield* Effect.forkChild(told);
      yield* waitFor("the question", () => called.includes(STATUS));
      yield* TestClock.adjust("4 seconds");
      assert.deepEqual(yield* Fiber.join(page), NOTHING);
      // What it was asked ends with the worker, which waits for it.
      yield* Deferred.succeed(speaks, undefined);
    })
  );
});

test("a worker that is not there says nothing of the account", async () => {
  const { exercise } = slackWorld({
    ...ENTRY,
    acts_as: { ...ACTS_AS, read: "slack::not-there" },
  });
  await exercise(
    Effect.gen(function* missing() {
      yield* connects("ada");
      assert.deepEqual(yield* told, NOTHING);
    })
  );
});

test("of two accounts only the one the worker does not act as is told", async () => {
  const { exercise, state } = slackWorld();
  state.workspaces = { one: "SLACK_ONE_USER_TOKEN", two: BO };
  await exercise(
    Effect.gen(function* two() {
      yield* connects("ada");
      yield* connects("bo");
      assert.deepEqual(yield* toldThen, {
        "ada-example-com": "slack",
        "bo-example-com": "nothing",
      });
    })
  );
});

test("a copy of one name is for the default account: another is not missed", async () => {
  const { exercise, state } = slackWorld({
    ...ENTRY,
    store_as: { readers: ["slack"], secret: "SLACK_TEAM_COPY" },
  });
  state.workspaces = { main: "SLACK_TEAM_COPY" };
  await exercise(
    Effect.gen(function* oneName() {
      yield* connects("ada");
      yield* connects("bo");
      const all = { "ada-example-com": "nothing", "bo-example-com": "nothing" };
      assert.deepEqual(yield* told, all);
      yield* setDefaultAccountLive.handler({
        account: "bo-example-com",
        service: "slack",
      });
      yield* TestClock.adjust("3 seconds");
      assert.deepEqual(yield* told, all);
      state.workspaces = { main: "SLACK_OTHER_COPY" };
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* toldThen, { ...all, "bo-example-com": "slack" });
    })
  );
});

test("an account that waits for the person's Allow is not said to be unused", async () => {
  const { store_as: _copy, ...rest } = ENTRY;
  const { exercise } = slackWorld({
    ...rest,
    deliver_on_allow: { reader: "slack", secret: "SLACK_{ACCOUNT}_USER_TOKEN" },
  });
  await exercise(
    Effect.gen(function* waiting() {
      yield* connects("ada");
      assert.deepEqual(yield* told, NOTHING);
    })
  );
});

test("a sign-in its service refuses is said to be over, and its worker is not asked", async () => {
  const { asked, exercise, state } = slackWorld();
  state.workspaces = {};
  onTestFinished(() => {
    provider.keys.set("key-of-ada", PEOPLE.ada);
  });
  await exercise(
    Effect.gen(function* refused() {
      yield* connects("ada");
      provider.keys.delete("key-of-ada");
      yield* checkAccountLive.handler({
        account: "ada-example-com",
        service: "slack",
      });
      asked();
      const [row] = (yield* list).accounts;
      assert.equal(row?.status, "needs_sign_in");
      assert.deepEqual(yield* told, NOTHING);
      assert.equal(asked(), 0);
    })
  );
});

/** Its service answers nobody, connect and the worker alike, until this is run. */
const goesAway = (status = 503) => {
  provider.meStatus = status;
  const back = () => {
    provider.meStatus = undefined;
  };
  onTestFinished(back);
  return back;
};

/** How often the service was asked who a key is of. */
const checks = () =>
  provider.apiCalls.filter((call) => call.includes("/api/me")).length;

test.each([
  // A 403 may be a firewall's: connect asks again after five minutes, not after one.
  ["is away", 503, "20 seconds"],
  ["takes no more calls for now", 429, "20 seconds"],
  ["doesn't allow it", 403, "5 minutes"],
] as const)(
  "an account is not called unused while its service %s, and is once that is back and the settings are still wrong",
  async (_what, status, wait) => {
    const { asked, exercise, state } = slackWorld();
    await exercise(
      Effect.gen(function* away() {
        yield* connects("ada");
        assert.deepEqual(yield* told, NOTHING);
        const back = goesAway(status);
        yield* TestClock.adjust("1 minute");
        // The worker acts as nobody, and connect's own proof is a minute old.
        assert.deepEqual(yield* toldThen, NOTHING);
        const before = checks();
        asked();
        // A page left open asks neither: connect's own next try does.
        yield* TestClock.adjust("40 seconds");
        assert.deepEqual(yield* told, NOTHING);
        assert.deepEqual([asked(), checks() - before], [0, 0]);
        yield* TestClock.adjust(wait);
        state.workspaces = { main: "SLACK_OTHER_USER_TOKEN" };
        back();
        yield* retryChecks("timer");
        assert.deepEqual(yield* toldThen, UNUSED);
      })
    );
  }
);

test("an account found unused stays so while its service is away, and is used as soon as the settings are right", async () => {
  const { asked, exercise, state } = slackWorld();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* established() {
      yield* connects("ada");
      assert.deepEqual(yield* toldThen, UNUSED);
      const back = goesAway();
      yield* checkAccountLive.handler({
        account: "ada-example-com",
        service: "slack",
      });
      const [row] = (yield* list).accounts;
      assert.ok(row !== undefined && isServiceAccount(row));
      assert.deepEqual([row.proof, row.not_used_by], ["unreachable", "slack"]);
      const before = checks();
      yield* TestClock.adjust("11 minutes");
      assert.deepEqual(yield* told, UNUSED);
      // What is established is not asked of the service again.
      assert.equal(checks() - before, 0);
      back();
      state.workspaces = { main: ADA };
      asked();
      yield* TestClock.adjust("3 seconds");
      assert.deepEqual(yield* told, NOTHING);
      assert.equal(asked(), 1);
      // It was cleared: the worker acting as nobody once more has to be established anew.
      goesAway();
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* told, NOTHING);
    })
  );
});

test("an account found unused stays so in a list that does not wait for the next look", async () => {
  const { called, exercise, state } = slackWorld();
  state.workspaces = {};
  const questions = () => called.filter((id) => id === STATUS).length;
  await exercise(
    Effect.gen(function* slowly() {
      yield* connects("ada");
      assert.deepEqual(yield* toldThen, UNUSED);
      yield* TestClock.adjust("61 seconds");
      const first = yield* Deferred.make<undefined>();
      const second = yield* Deferred.make<undefined>();
      state.silent = first;
      called.length = 0;
      const page = yield* Effect.forkChild(told);
      yield* waitFor("the first question", () => questions() === 1);
      state.silent = second;
      yield* Deferred.succeed(first, undefined);
      yield* waitFor("the second question", () => questions() === 2);
      yield* TestClock.adjust("4 seconds");
      assert.deepEqual(yield* Fiber.join(page), UNUSED);
      yield* Deferred.succeed(second, undefined);
    })
  );
});

test("an account found unused stays so while its worker fails or says nothing in time", async () => {
  const { called, exercise, state } = slackWorld();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* silent() {
      yield* connects("ada");
      assert.deepEqual(yield* toldThen, UNUSED);
      state.fails = true;
      yield* TestClock.adjust("2 minutes");
      assert.deepEqual(yield* told, UNUSED);
      state.fails = false;
      const speaks = yield* Deferred.make<undefined>();
      state.silent = speaks;
      yield* TestClock.adjust("2 minutes");
      called.length = 0;
      const page = yield* Effect.forkChild(told);
      yield* waitFor("the question", () => called.includes(STATUS));
      yield* TestClock.adjust("4 seconds");
      assert.deepEqual(yield* Fiber.join(page), UNUSED);
      yield* Deferred.succeed(speaks, undefined);
      state.silent = undefined;
      state.workspaces = { main: ADA };
      yield* TestClock.adjust("3 seconds");
      assert.deepEqual(yield* told, NOTHING);
    })
  );
});

test("while one account's service gives no yes, another found unused stays so", async () => {
  const { exercise, state } = slackWorld();
  state.workspaces = { two: BO };
  await exercise(
    Effect.gen(function* beside() {
      yield* connects("ada");
      yield* connects("bo");
      const ada = { "ada-example-com": "slack", "bo-example-com": "nothing" };
      assert.deepEqual(yield* toldThen, ada);
      goesAway();
      state.workspaces = {};
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* told, ada);
    })
  );
});

test("a key only its owner reads is not sent to ask whether its service takes it", async () => {
  const entry = {
    ...ENTRY,
    description: {
      ...slack,
      auth: {
        in: "header" as const,
        name: "x-api-key",
        read_by: "owner" as const,
        type: "api_key" as const,
      },
    },
  };
  const { exercise, state } = slackWorld(entry, { owner_reads: ["slack"] });
  state.workspaces = {};
  await exercise(
    Effect.gen(function* ownersOnly() {
      yield* connects("ada");
      const before = checks();
      assert.deepEqual(yield* toldThen, NOTHING);
      assert.equal(checks() - before, 0);
    })
  );
});

test("a check the person asks for asks the worker anew, and the list says while that goes on", async () => {
  const { asked, exercise, state } = slackWorld();
  const checking = list.pipe(
    Effect.map(({ accounts }) => {
      const [row] = accounts;
      assert.ok(row !== undefined && isServiceAccount(row));
      return row.use_checking;
    })
  );
  await exercise(
    Effect.gen(function* checked() {
      yield* connects("ada");
      assert.deepEqual(yield* told, NOTHING);
      // It stops, within the minute its last answer holds.
      state.workspaces = {};
      assert.deepEqual(yield* told, NOTHING);
      asked();
      yield* checkAccountLive.handler({
        account: "ada-example-com",
        service: "slack",
      });
      assert.equal(yield* checking, true);
      assert.equal(yield* checking.pipe(calledBy("harness")), undefined);
      yield* lookEnds;
      assert.deepEqual(yield* told, UNUSED);
      assert.equal(yield* checking, undefined);
    })
  );
});

test("pages that ask together share each question and one hand-over", async () => {
  const { asked, exercise, state } = slackWorld();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* together() {
      yield* connects("ada");
      asked();
      const pages = Effect.all([told, told, told], {
        concurrency: "unbounded",
      });
      assert.deepEqual(yield* pages, [NOTHING, NOTHING, NOTHING]);
      assert.equal(asked(), 2);
      yield* lookEnds;
      assert.equal(asked(), 1);
      assert.deepEqual(yield* pages, [UNUSED, UNUSED, UNUSED]);
      assert.equal(asked(), 0);
    })
  );
});

test("a list does not wait for a slow answer after the hand-over: the pages read again once it is there", async () => {
  const { called, exercise, made, state } = slackWorld();
  const questions = () => called.filter((id) => id === STATUS).length;
  await exercise(
    Effect.gen(function* late() {
      yield* connects("ada");
      made.secrets.delete(ADA);
      const first = yield* Deferred.make<undefined>();
      const second = yield* Deferred.make<undefined>();
      state.silent = first;
      const page = yield* Effect.forkChild(told);
      yield* waitFor("the first question", () => questions() === 1);
      yield* TestClock.adjust("3 seconds");
      state.silent = second;
      yield* Deferred.succeed(first, undefined);
      yield* waitFor("the second question", () => questions() === 2);
      yield* TestClock.adjust("1 second");
      assert.deepEqual(yield* Fiber.join(page), NOTHING);
      assert.ok(!called.includes(checksFinished.id));
      yield* Deferred.succeed(second, undefined);
      yield* waitFor("the pages to be told", () =>
        called.includes(checksFinished.id)
      );
      assert.deepEqual(yield* told, NOTHING);
    })
  );
});

test("no other worker's function is called, and nothing the worker says goes into an answer, a log or a trace", async () => {
  const kept: string[] = [];
  const { called, exercise, state } = slackWorld(ENTRY, {
    onEvent: (event) => {
      // The worker's own event of its own failure is the worker's to keep.
      if (event.action !== STATUS) {
        kept.push(JSON.stringify(event));
      }
    },
    onLog: (_level, message, event) => {
      kept.push(message, JSON.stringify(event?.getContext()));
    },
  });
  const { traced, tracer } = recordingTracer();
  state.workspaces = { mine: "SLACK_MINE_USER_TOKEN", other: BO };
  await exercise(
    Effect.gen(function* quiet() {
      yield* connects("ada");
      called.length = 0;
      kept.push(JSON.stringify(yield* list));
      yield* lookEnds;
      kept.push(JSON.stringify(yield* list));
      state.fails = true;
      yield* TestClock.adjust("1 minute");
      kept.push(JSON.stringify(yield* list));
      assert.deepEqual(
        [...new Set(called)].filter((id) => !id.startsWith("state::")),
        // And connect's own word to its pages.
        [STATUS, checksFinished.id]
      );
      assert.ok(traced.some((line) => line.includes(STATUS)));
      assert.deepEqual(
        [...kept, ...traced].filter((line) =>
          /words-of-the-worker|U0BO|configured_tokens|SLACK_MINE/u.test(line)
        ),
        []
      );
    }).pipe(Effect.withTracer(tracer))
  );
});

test("an entry without acts_as is as it was, and nothing is asked", async () => {
  const { asked, exercise, state } = slackWorld(WITHOUT);
  state.workspaces = {};
  await exercise(
    Effect.gen(function* before() {
      yield* connects("ada");
      assert.deepEqual(yield* told, NOTHING);
      assert.equal(asked(), 0);
    })
  );
});

const { identity: _identity, ...nobody } = slack;
const actsAs = (change: Partial<typeof ACTS_AS>) => ({
  ...ENTRY,
  acts_as: { ...ACTS_AS, ...change },
});

test.each<[string, unknown, string | undefined]>([
  ["Slack's", ENTRY, undefined],
  [
    "one read on the person's Allow",
    {
      acts_as: ACTS_AS,
      deliver_on_allow: { reader: "slack", secret: "SLACK_COPY" },
      description: slack,
      owner: "slack",
    },
    undefined,
  ],
  [
    "another worker's function",
    actsAs({ read: "gateway::status" }),
    "acts_as_not_owner",
  ],
  [
    "a worker whose name only begins so",
    actsAs({ read: "slack-bot::status" }),
    "acts_as_not_owner",
  ],
  ["no function at all", actsAs({ read: "slack::" }), "acts_as_not_owner"],
  [
    "a function with a space in it",
    actsAs({ read: "slack::a b" }),
    "acts_as_not_owner",
  ],
  ["an empty path", actsAs({ people: "" }), "acts_as_path"],
  ["a path with a gap", actsAs({ people: "workspaces..user" }), "acts_as_path"],
  [
    "a path of another kind",
    actsAs({ people: "/workspaces/0" }),
    "acts_as_path",
  ],
  [
    "no identity",
    { ...ENTRY, description: nobody },
    "acts_as_without_identity",
  ],
  [
    "no copy",
    { acts_as: ACTS_AS, description: slack, owner: "slack" },
    "acts_as_without_copy",
  ],
  [
    "a copy its worker does not read",
    { ...ENTRY, store_as: { readers: [], secret: "SLACK_COPY" } },
    "acts_as_without_copy",
  ],
  ["no path", { ...ENTRY, acts_as: { read: STATUS } }, "entry_unreadable"],
  // Two sites may give one id to two people. No declared service has a site at all.
  [
    "a site each account gives",
    {
      ...ENTRY,
      description: {
        ...slack,
        site: { example: "acme", kind: "label", name: "workspace" },
      },
    },
    "address_chosen_later",
  ],
])("an acts_as with %s is judged by its code", (_what, entry, reason) => {
  assert.equal(judge([entry], true)[0]?.reason, reason);
});

const ids = (answer: Json, people: string) =>
  peopleAt(answer, people).pipe(
    Option.map((found) => [...found]),
    Option.getOrUndefined
  );

const TEAM = {
  ...ENTRY,
  store_as: { readers: ["slack"], secret: "SLACK_TEAM_COPY" },
};

test("a copy connect could not write is not blamed on the worker's settings", async () => {
  const { exercise, made } = slackWorld();
  await exercise(
    Effect.gen(function* notWritten() {
      yield* connects("ada");
      made.secrets.delete(ADA);
      made.refuseWrites.add(ADA);
      assert.deepEqual(yield* toldThen, NOTHING);
      // Nor within the ten minutes in which it is not handed over again.
      yield* TestClock.adjust("2 minutes");
      assert.deepEqual(yield* toldThen, NOTHING);
    })
  );
});

test("a name held by a secret connect may not read is not blamed on the worker's settings", async () => {
  const { exercise, made } = slackWorld();
  await exercise(
    Effect.gen(function* forbidden() {
      yield* connects("ada");
      made.secrets.set(ADA, "somebody-elses");
      made.forbidden.add(ADA);
      assert.deepEqual(yield* toldThen, NOTHING);
    })
  );
});

test("a new default whose copy can't be written is not blamed on the worker's settings", async () => {
  const { exercise, made, state } = slackWorld(TEAM);
  state.workspaces = { main: "SLACK_TEAM_COPY" };
  await exercise(
    Effect.gen(function* switched() {
      yield* connects("ada");
      yield* connects("bo");
      made.refuseWrites.add("SLACK_TEAM_COPY");
      yield* setDefaultAccountLive.handler({
        account: "bo-example-com",
        service: "slack",
      });
      yield* TestClock.adjust("1 minute");
      const all = { "ada-example-com": "nothing", "bo-example-com": "nothing" };
      assert.deepEqual(yield* toldThen, all);
    })
  );
});

test("a worker that acts as nobody for some seconds is never told of", async () => {
  const { called, exercise, state } = slackWorld();
  // As Slack's does after a start: a secret it could not read is not read again for ten seconds.
  state.workspaces = {};
  await exercise(
    Effect.gen(function* momentary() {
      yield* connects("ada");
      assert.deepEqual(yield* told, NOTHING);
      yield* TestClock.adjust("9 seconds");
      assert.deepEqual(yield* told, NOTHING);
      state.workspaces = { main: ADA };
      called.length = 0;
      yield* lookEnds;
      assert.deepEqual(yield* told, NOTHING);
      assert.ok(!called.includes(checksFinished.id));
    })
  );
});

test("a look asks its last question only after ten seconds, and an answer that has the account meanwhile ends it", async () => {
  const { exercise, state } = slackWorld();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* meanwhile() {
      const { looks } = yield* InUse;
      yield* connects("ada");
      assert.deepEqual(yield* told, NOTHING);
      yield* TestClock.adjust("10 seconds");
      // Longer than the rest of a look takes.
      yield* connects("bo");
      assert.equal(looks.size, 1);
      state.workspaces = { main: ADA };
      const all = { "ada-example-com": "nothing", "bo-example-com": "nothing" };
      assert.deepEqual(yield* told, all);
      state.workspaces = {};
      yield* TestClock.adjust("1 second");
      yield* waitFor("the second look to end", () => looks.size === 0);
      assert.deepEqual(yield* told, all);
    })
  );
});

test("a copy that is lost while a look goes on, or written only then, is not blamed on the settings", async () => {
  const { exercise, made, state } = slackWorld();
  await exercise(
    Effect.gen(function* onTheWay() {
      yield* connects("ada");
      state.workspaces = {};
      assert.deepEqual(yield* told, NOTHING);
      made.secrets.delete(ADA);
      yield* lookEnds;
      assert.deepEqual(yield* told, NOTHING);
      // Now it is not there at first: the worker may keep that it could not read it.
      made.refuseWrites.add(ADA);
      yield* TestClock.adjust("10 minutes");
      assert.deepEqual(yield* told, NOTHING);
      made.refuseWrites.delete(ADA);
      yield* syncDeclared();
      assert.equal(made.secrets.get(ADA), "key-of-ada");
      yield* lookEnds;
      assert.deepEqual(yield* told, NOTHING);
    })
  );
});

/** The first account's row, as connect's own page has it. */
const firstRow = list.pipe(
  Effect.map(({ accounts: [row] }) => {
    assert.ok(row !== undefined && isServiceAccount(row));
    return row;
  })
);

test("a finding goes with its reason: the settings are right by now, and the copy is lost and can't be written", async () => {
  const { called, exercise, made, state } = slackWorld();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* lost() {
      yield* connects("ada");
      yield* Effect.forkChild(retryMissedChecks);
      assert.deepEqual(yield* toldThen, UNUSED);
      state.workspaces = { main: ADA };
      made.secrets.delete(ADA);
      made.refuseWrites.add(ADA);
      called.length = 0;
      yield* TestClock.adjust("1 minute");
      // An open page is told, as when it is used again.
      yield* waitFor("the pages to be told", () =>
        called.includes(checksFinished.id)
      );
      assert.deepEqual(yield* told, NOTHING);
      yield* TestClock.adjust("15 minutes");
      assert.deepEqual(yield* toldThen, NOTHING);
    })
  );
});

test("a finding stands while the store can't say whether the copy is there", async () => {
  const { exercise, made, state } = slackWorld();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* storeAway() {
      yield* connects("ada");
      assert.deepEqual(yield* toldThen, UNUSED);
      made.readsDown = true;
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* toldThen, UNUSED);
      made.readsDown = false;
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* toldThen, UNUSED);
    })
  );
});

const makesDefault = (account: string) =>
  setDefaultAccountLive.handler({ account, service: "slack" });

test("a finding does not outlive a switch of the default, whether the copy comes back or not", async () => {
  const { exercise, made, state } = slackWorld(TEAM);
  state.workspaces = {};
  await exercise(
    Effect.gen(function* backAndForth() {
      const all = { "ada-example-com": "nothing", "bo-example-com": "nothing" };
      yield* connects("ada");
      yield* connects("bo");
      assert.deepEqual(yield* toldThen, { ...all, "ada-example-com": "slack" });
      yield* makesDefault("bo-example-com");
      state.workspaces = { main: "SLACK_TEAM_COPY" };
      yield* TestClock.adjust("3 seconds");
      assert.deepEqual(yield* told, all);
      // The worker is one answer behind: it still acts as the one before.
      state.answers = { workspaces: [{ user: { user_id: PEOPLE.bo.id } }] };
      yield* makesDefault("ada-example-com");
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* told, all);
      delete state.answers;
      yield* lookEnds;
      yield* TestClock.adjust("3 seconds");
      assert.deepEqual(yield* told, all);
      // And once more, with a copy that can't be written.
      yield* makesDefault("bo-example-com");
      yield* TestClock.adjust("1 hour");
      assert.deepEqual(yield* told, all);
      made.refuseWrites.add("SLACK_TEAM_COPY");
      yield* makesDefault("ada-example-com");
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* toldThen, all);
    })
  );
});

test("the list says that the last answer lacked an account, also where no look goes on, and never of one that needs a sign-in", async () => {
  const { exercise, made, state } = slackWorld();
  state.workspaces = { one: ADA, two: BO };
  onTestFinished(() => {
    provider.keys.set("key-of-ada", PEOPLE.ada);
  });
  await exercise(
    Effect.gen(function* lacked() {
      const { looks } = yield* InUse;
      yield* connects("ada");
      yield* connects("bo");
      assert.equal((yield* firstRow).use_checking, undefined);
      made.secrets.delete(ADA);
      made.refuseWrites.add(ADA);
      yield* TestClock.adjust("1 minute");
      yield* told;
      yield* lookEnds;
      assert.equal(looks.size, 0);
      // Of the two, only the one that was lacking.
      const rows = (yield* list).accounts.filter(isServiceAccount);
      assert.deepEqual(
        rows.map((row) => [row.account, row.not_used_by, row.use_checking]),
        [
          ["ada-example-com", undefined, true],
          ["bo-example-com", undefined, undefined],
        ]
      );
      provider.keys.delete("key-of-ada");
      yield* checkAccountLive.handler({
        account: "ada-example-com",
        service: "slack",
      });
      const row = yield* firstRow;
      assert.deepEqual(
        [row.status, row.use_checking],
        ["needs_sign_in", undefined]
      );
    })
  );
});

test("of two services of one sign-in, what is still found out of one is not lost beside the other", async () => {
  const other = {
    ...WITHOUT,
    acts_as: { ...ACTS_AS, read: "slack::not-there" },
    description: { ...slack, id: "slack-files", name: "Slack files" },
    store_as: { readers: ["slack"], secret: "FILES_{ACCOUNT}_USER_TOKEN" },
  };
  const suite = { id: "slack", name: "Slack" };
  const joined = <A extends { readonly description: Service }>(entry: A) => ({
    ...entry,
    description: { ...entry.description, suite },
  });
  // The one that says nothing comes first.
  const { exercise, state } = slackWorld(joined(other), {}, joined(ENTRY));
  state.workspaces = {};
  await exercise(
    Effect.gen(function* beside() {
      yield* linkNewKeyLive.handler({ key: "key-of-ada", service: "slack" });
      yield* TestClock.adjust("3 seconds");
      const before = yield* firstRow;
      assert.deepEqual(before.services.toSorted(), ["slack", "slack-files"]);
      assert.equal(before.use_checking, true);
      yield* lookEnds;
      const row = yield* firstRow;
      assert.deepEqual(
        [row.not_used_by, row.not_used_service],
        ["slack", "slack"]
      );
    })
  );
});

test("a look that came to nothing is followed up by itself, and asks the service ever more rarely", async () => {
  const { called, exercise, state } = slackWorld();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* followed() {
      const { looks } = yield* InUse;
      yield* connects("ada");
      yield* Effect.forkChild(retryMissedChecks);
      yield* told;
      const before = checks();
      /** A look that has its first answer and waits to ask its last question. */
      const lookWaits = waitFor(
        "a look",
        Effect.suspend(() => {
          const look = looks.get("slack");
          return look === undefined
            ? Effect.succeed(false)
            : Deferred.isDone(look.answer);
        })
      );
      // Its last question is not answered, each time.
      const lastFails = Effect.gen(function* failing() {
        yield* lookWaits;
        state.fails = true;
        yield* lookEnds;
        state.fails = false;
      });
      yield* lastFails;
      assert.equal(checks() - before, 1);
      yield* TestClock.adjust("1 minute");
      yield* lastFails;
      assert.equal(checks() - before, 2);
      // The third comes five minutes after the second.
      yield* TestClock.adjust("3 minutes");
      assert.equal(looks.size, 0);
      called.length = 0;
      let seconds = 0;
      yield* waitFor(
        "a third look",
        Effect.suspend(() => {
          seconds += 1;
          return TestClock.adjust("1 second").pipe(Effect.as(looks.size === 1));
        })
      );
      // Within a round or two of when it was due.
      assert.ok(seconds > 60 && seconds < 260, String(seconds));
      yield* lookWaits;
      yield* lookEnds;
      yield* waitFor("the pages to be told", () =>
        called.includes(checksFinished.id)
      );
      assert.equal(checks() - before, 3);
      assert.deepEqual(yield* told, UNUSED);
    })
  );
});

test("an open page learns within a minute that an account is used again, and its service is not asked for it", async () => {
  const { called, exercise, state } = slackWorld();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* again() {
      yield* connects("ada");
      yield* Effect.forkChild(retryMissedChecks);
      assert.deepEqual(yield* toldThen, UNUSED);
      const before = checks();
      state.workspaces = { main: ADA };
      called.length = 0;
      yield* TestClock.adjust("1 minute");
      yield* waitFor("the pages to be told", () =>
        called.includes(checksFinished.id)
      );
      assert.equal(checks() - before, 0);
      assert.deepEqual(yield* told, NOTHING);
    })
  );
});

test("an open page learns it too when another page saw first that an account is used again", async () => {
  const { called, exercise, state } = slackWorld();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* twoPages() {
      yield* connects("ada");
      yield* told;
      yield* lookEnds;
      assert.deepEqual(yield* told, UNUSED);
      yield* Effect.forkChild(retryMissedChecks);
      state.workspaces = { main: ADA };
      yield* TestClock.adjust("3 seconds");
      called.length = 0;
      // The other page's list.
      assert.deepEqual(yield* told, NOTHING);
      yield* TestClock.adjust("1 minute");
      yield* waitFor("the open page to be told", () =>
        called.includes(checksFinished.id)
      );
      // Once is enough.
      called.length = 0;
      yield* TestClock.adjust("3 minutes");
      assert.equal(called.includes(checksFinished.id), false);
    })
  );
});

test("a check the person asks for begins a second look, however short a while ago the last one was", async () => {
  const { exercise, state } = slackWorld();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* pressed() {
      yield* connects("ada");
      const back = goesAway();
      assert.deepEqual(yield* toldThen, NOTHING);
      back();
      yield* checkAccountLive.handler({
        account: "ada-example-com",
        service: "slack",
      });
      assert.deepEqual(yield* toldThen, UNUSED);
    })
  );
});

test("the ids are found through lists in lists, and a place that is not there says nothing", () => {
  assert.deepEqual(ids({ me: { id: 7 } }, "me.id"), ["7"]);
  assert.equal(ids({ me: {} }, "me.id"), undefined);
  assert.equal(ids({ me: null }, "me.id"), undefined);
  assert.deepEqual(ids(["a", "b"], "*"), ["a", "b"]);
  assert.deepEqual(ids([], "*"), []);
  const teams = [{ people: [{ id: "a" }, {}] }, {}, { people: null }];
  assert.deepEqual(ids({ teams }, "teams.*.people.*.id"), ["a"]);
  assert.equal(
    ids({ teams: [{ people: 1 }] }, "teams.*.people.*.id"),
    undefined
  );
});

/** iii's notify beside Slack's worker, and the scheduled look that tells the person. */
const notified = () => {
  const said: (typeof notifyPerson.input.Type)[] = [];
  const takenBack: string[] = [];
  const notify = serve(
    implement(notifyPerson, (notice) =>
      Effect.sync(() => {
        said.push(notice);
        return {};
      })
    ),
    implement(withdrawNotice, ({ deliveryId }) =>
      Effect.sync(() => {
        takenBack.push(deliveryId);
        return {};
      })
    )
  );
  const look = tellPerson(() => "Slack").pipe(Effect.provide(notify));
  return { look, said, takenBack };
};

test("a finding the worker does not confirm since sends no notice", async () => {
  const { exercise, state } = slackWorld();
  const { look, said } = notified();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* unconfirmed() {
      yield* connects("ada");
      assert.deepEqual(yield* toldThen, UNUSED);
      state.fails = true;
      for (let round = 0; round < 3; round += 1) {
        yield* TestClock.adjust("10 minutes");
        assert.equal(yield* look, 0);
      }
      // One that is confirmed, one that is not, and one again: never two in a row.
      for (const fails of [false, true, false]) {
        state.fails = fails;
        yield* TestClock.adjust("10 minutes");
        assert.equal(yield* look, 0);
      }
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      assert.equal(said.length, 1);
    })
  );
});

test("no notice goes out while the service can't be checked", async () => {
  const { exercise, state } = slackWorld();
  const { look } = notified();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* unreachable() {
      yield* connects("ada");
      assert.deepEqual(yield* toldThen, UNUSED);
      goesAway();
      yield* checkAccountLive.handler({
        account: "ada-example-com",
        service: "slack",
      });
      for (let round = 0; round < 3; round += 1) {
        yield* TestClock.adjust("10 minutes");
        assert.equal(yield* look, 0);
      }
      assert.deepEqual(yield* told, UNUSED);
    })
  );
});

test("the notice of an account that is not used goes once its sign-in is over", async () => {
  const { exercise, state } = slackWorld();
  const { look, said, takenBack } = notified();
  state.workspaces = {};
  onTestFinished(() => {
    provider.keys.set("key-of-ada", PEOPLE.ada);
  });
  await exercise(
    Effect.gen(function* signedOut() {
      yield* connects("ada");
      assert.deepEqual(yield* toldThen, UNUSED);
      yield* look;
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      provider.keys.delete("key-of-ada");
      yield* checkAccountLive.handler({
        account: "ada-example-com",
        service: "slack",
      });
      yield* look;
      assert.deepEqual(takenBack, [said[0]?.deliveryId]);
    })
  );
});

test("the person is told once of an account its worker does not use, and that goes once it is used", async () => {
  const { exercise, state } = slackWorld();
  const { look, said, takenBack } = notified();
  await exercise(
    Effect.gen(function* telling() {
      yield* connects("ada");
      assert.equal(yield* look, 0);
      state.workspaces = {};
      yield* TestClock.adjust("10 minutes");
      // It may be a moment's: this look only begins to find out.
      assert.equal(yield* look, 0);
      yield* lookEnds;
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 0);
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 1);
      const [notice] = said;
      assert.equal(notice?.title, "Slack isn't used");
      assert.equal(
        notice.body,
        "The key works, but iii doesn't use it. Open Connections in iii to see why."
      );
      assert.match(
        notice.details,
        /^Slack \(ada@example\.com\) isn't used\. Slack accepts this key/u
      );
      yield* TestClock.adjust("1 day");
      assert.equal(yield* look, 0);
      // Nobody can tell now: what was told stands.
      state.fails = true;
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 0);
      assert.deepEqual(takenBack, []);
      state.fails = false;
      state.workspaces = { main: ADA };
      yield* TestClock.adjust("10 minutes");
      assert.equal(yield* look, 0);
      assert.deepEqual(takenBack, [notice.deliveryId]);
      assert.equal(said.length, 1);
    })
  );
});
