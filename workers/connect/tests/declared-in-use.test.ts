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
import { retryChecks } from "../src/check.ts";
import { checksFinished, isServiceAccount } from "../src/contracts.ts";
import type { DeclaredEntry, Service } from "../src/contracts.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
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
  options: WorldOptions = {}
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
  const declarations = declarationsOf(entry);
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
      assert.deepEqual(yield* told.pipe(calledBy("browser:tab")), UNUSED);
      // Once before its copy was handed over again, and once after.
      assert.equal(asked(), 2);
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
      // Gone again at once: it is not handed over a second time so soon.
      made.secrets.delete(ADA);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(yield* told, UNUSED);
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
      assert.deepEqual(yield* told, {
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
      assert.deepEqual(yield* told, { ...all, "bo-example-com": "slack" });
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
  ["is away", 503, "10 seconds"],
  ["takes no more calls for now", 429, "10 seconds"],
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
        assert.deepEqual(yield* told, NOTHING);
        const before = checks();
        asked();
        // A page left open asks neither: connect's own next try does.
        yield* TestClock.adjust("50 seconds");
        assert.deepEqual(yield* told, NOTHING);
        assert.deepEqual([asked(), checks() - before], [0, 0]);
        yield* TestClock.adjust(wait);
        state.workspaces = { main: "SLACK_OTHER_USER_TOKEN" };
        back();
        yield* retryChecks("timer");
        assert.deepEqual(yield* told, UNUSED);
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
      assert.deepEqual(yield* told, UNUSED);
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
      assert.deepEqual(yield* told, UNUSED);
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
      assert.deepEqual(yield* told, UNUSED);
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
      assert.deepEqual(yield* told, ada);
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
      assert.deepEqual(yield* told, NOTHING);
      assert.equal(checks() - before, 0);
    })
  );
});

test("a check the person asks for asks the worker anew", async () => {
  const { asked, exercise, state } = slackWorld();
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
      assert.deepEqual(yield* told, UNUSED);
    })
  );
});

test("pages that ask together share one question and one hand-over", async () => {
  const { asked, exercise, state } = slackWorld();
  state.workspaces = {};
  await exercise(
    Effect.gen(function* together() {
      yield* connects("ada");
      asked();
      const pages = yield* Effect.all([told, told, told], {
        concurrency: "unbounded",
      });
      assert.deepEqual(pages, [UNUSED, UNUSED, UNUSED]);
      assert.equal(asked(), 2);
    })
  );
});

test("a list does not wait for a slow second answer: the pages read again once it is there", async () => {
  const { called, exercise, state } = slackWorld();
  state.workspaces = {};
  const questions = () => called.filter((id) => id === STATUS).length;
  await exercise(
    Effect.gen(function* late() {
      yield* connects("ada");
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
      assert.deepEqual(yield* told, UNUSED);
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
      state.fails = true;
      yield* TestClock.adjust("1 minute");
      kept.push(JSON.stringify(yield* list));
      assert.deepEqual(
        [...new Set(called)].filter((id) => !id.startsWith("state::")),
        [STATUS]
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
])("an acts_as with %s is judged by its code", (_what, entry, reason) => {
  assert.equal(judge([entry], true)[0]?.reason, reason);
});

const ids = (answer: Json, people: string) =>
  peopleAt(answer, people).pipe(
    Option.map((found) => [...found]),
    Option.getOrUndefined
  );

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

test("the person is told once of an account its worker does not use, and that goes once it is used", async () => {
  const { exercise, state } = slackWorld();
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
  await exercise(
    Effect.gen(function* telling() {
      yield* connects("ada");
      assert.equal(yield* look, 0);
      state.workspaces = {};
      yield* TestClock.adjust("10 minutes");
      // It may be a moment's: only the next look tells.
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
