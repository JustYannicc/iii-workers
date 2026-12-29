// What connect knows of another worker hangs on what was asked of: an answer or a look that is late says
// nothing of an account, a sign-in or a default that is another by then, and an account no answer was
// about is Checking, never Connected. Who may have connect wait for a worker is here too, and what
// brings an error that was mended to an open page.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { waitFor } from "iii-effect";
import { test } from "vitest";

import { retryMissedChecks } from "../src/check-recovery.ts";
import { retryChecks } from "../src/check.ts";
import { listConnectionsLive } from "../src/connections-list.ts";
import { isServiceAccount } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { followUses, usesNow } from "../src/declared-in-use.ts";
import { areUsed, InUse } from "../src/declared-use.ts";
import {
  checkAccountLive,
  checkAccountsLive,
  listAccountsLive,
  renameAccountLive,
  setDefaultAccountLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { KNOWN_MS, LastAnswers } from "../src/last-answers.ts";
import { listServicesLive } from "../src/services.ts";
import { accountsIncludingSteps } from "../src/steps-accounts.ts";
import { workersCameBack } from "../src/worker-changes.ts";
import {
  accounts,
  checks,
  connections,
  services,
  servicesAway,
  world,
} from "./lists-world.ts";
import type { Answers } from "./lists-world.ts";
import { caller, PAGE } from "./refusal-fixture.ts";

const ADA = "ada-example-com";
const BO = "bo-example-com";
const WHO = "slack::who";
const at = (account: string) => ({ account, service: "slack" });
const connects = (name: string) =>
  linkNewKeyLive.handler({ key: `key-of-${name}`, service: "slack" });

/** What the list says of each account's use. */
const told = listAccountsLive.handler({}).pipe(
  Effect.map(({ accounts: rows }) =>
    Object.fromEntries(
      rows.filter(isServiceAccount).map((row) => {
        const missing = row.use_missing === true ? "missing" : "fine";
        return [
          row.account,
          row.use_checking === true ? "checking" : (row.not_used_by ?? missing),
        ];
      })
    )
  )
);
/** Every question is answered. */
const answered = Effect.gen(function* answering() {
  const { reads, uses } = yield* LastAnswers;
  yield* waitFor("the answers", () => !(reads.isAsking() || uses.isAsking()));
});
const toldThen = told.pipe(Effect.andThen(answered), Effect.andThen(told));
/** A second look comes to its end, and the list says what came of it. */
const lookEnds = Effect.gen(function* ending() {
  const { looks } = yield* InUse;
  yield* TestClock.adjust("11 seconds");
  yield* waitFor("the second look to end", () => looks.size === 0);
});
const acting = (...ids: readonly string[]) => ({ after: 0, ids });

test("an account that works again after the question says Checking until an answer is about it", async () => {
  const { count, exercise } = world(() => acting("U0ADA"));
  await exercise(
    Effect.gen(function* backLater() {
      yield* connects("bo");
      const back = servicesAway();
      yield* checkAccountLive.handler(at(BO));
      back();
      assert.deepEqual(yield* toldThen, { [ADA]: "fine", [BO]: "fine" });
      yield* TestClock.adjust("1 minute");
      yield* retryChecks("timer");
      const before = count(WHO);
      assert.deepEqual(yield* told, { [ADA]: "fine", [BO]: "checking" });
      yield* waitFor("a question", () => count(WHO) > before);
      yield* answered;
      yield* lookEnds;
      assert.deepEqual(yield* told, { [ADA]: "fine", [BO]: "slack" });
    })
  );
});

/** Slack's first answer is slow and has the account; no later one has. */
const slowFirst: Answers = (times) =>
  times === 0 ? { after: 3000, ids: ["U0ADA"] } : acting();

test.each([
  ["the person asked for a check", checkAccountLive.handler(at(ADA))],
  [
    "the account got another key",
    linkNewKeyLive.handler({
      account: ADA,
      key: "another-key-of-ada",
      service: "slack",
    }),
  ],
])(
  "an answer to a question from before %s says nothing any more",
  async (_what, act) => {
    const { count, exercise } = world(slowFirst);
    await exercise(
      Effect.gen(function* overtaken() {
        assert.equal(yield* accounts, "checking");
        yield* waitFor("the first question", () => count(WHO) === 1);
        yield* TestClock.adjust("1 second");
        yield* act;
        yield* accounts;
        yield* waitFor("the second question", () => count(WHO) >= 2);
        assert.equal(yield* accounts, "checking");
        yield* TestClock.adjust("2 seconds");
        yield* answered;
        assert.equal(yield* accounts, "checking");
        yield* lookEnds;
        assert.equal(yield* accounts, "slack");
      })
    );
  }
);

test("an answer that comes after a later question's says nothing of an account both were about", async () => {
  const { count, exercise } = world(slowFirst);
  await exercise(
    Effect.gen(function* overtaken() {
      yield* told;
      yield* waitFor("the first question", () => count(WHO) === 1);
      yield* TestClock.adjust("1 second");
      // Another account to look for: a question about both.
      yield* connects("bo");
      yield* told;
      yield* answered;
      const both = { [ADA]: "checking", [BO]: "checking" };
      assert.deepEqual(yield* told, both);
      yield* TestClock.adjust("2 seconds");
      for (let turn = 0; turn < 20; turn += 1) {
        yield* Effect.yieldNow;
      }
      assert.deepEqual(yield* told, both);
      yield* lookEnds;
      assert.deepEqual(yield* told, { [ADA]: "slack", [BO]: "slack" });
    })
  );
});

test("only connect's page has a check wait for the worker, and only what the page reads asks it", async () => {
  const { count, exercise } = world((times) =>
    times === 0 ? acting("U0ADA") : { after: 0 }
  );
  await exercise(
    Effect.gen(function* asksFor() {
      yield* accounts;
      yield* answered;
      assert.equal(yield* accounts, "proved");
      yield* TestClock.adjust("1 minute");
      const before = count(WHO);
      // The clock stands still, so a check that waits for the worker never ends.
      yield* checkAccountLive
        .handler(at(ADA))
        .pipe(caller("connect::accounts::check", "harness"));
      assert.equal(count(WHO), before);
      // What was known is void all the same: the check was about this account.
      assert.equal(yield* accounts, "checking");
      yield* waitFor("the page's question", () => count(WHO) === before + 1);
    })
  );
});

test("a default that was another meanwhile is asked about anew, though no list was read between", async () => {
  const { exercise } = world(() => acting("U0ADA", "U0BO"), {
    secret: "SLACK_TEAM_COPY",
  });
  await exercise(
    Effect.gen(function* undone() {
      yield* connects("bo");
      yield* setDefaultAccountLive.handler(at(ADA));
      assert.equal((yield* toldThen)[ADA], "fine");
      yield* setDefaultAccountLive.handler(at(BO));
      yield* setDefaultAccountLive.handler(at(ADA));
      assert.equal((yield* told)[ADA], "checking");
      yield* answered;
      assert.equal((yield* told)[ADA], "fine");
    })
  );
});

test("a worker that connected again is asked once by two lists that name the same read", async () => {
  const { count, exercise } = world(() => ({ after: 1000, works: true }), {
    alsoOwnKey: true,
  });
  const both = Effect.all([services, connections]);
  const own = "notes::own";
  const ends = TestClock.adjust("1 second").pipe(Effect.andThen(answered));
  await exercise(
    Effect.gen(function* backAgain() {
      yield* both;
      yield* waitFor("the question", () => count(own) === 1);
      yield* ends;
      assert.deepEqual(yield* both, ["working", "working"]);
      yield* TestClock.adjust("30 seconds");
      const before = count(own);
      yield* workersCameBack(new Set(["keyed", "notes"]));
      yield* TestClock.adjust("1 second");
      assert.deepEqual(yield* both, ["checking", "checking"]);
      yield* waitFor("the question", () => count(own) > before);
      yield* ends;
      assert.deepEqual(yield* both, ["working", "working"]);
      assert.equal(count(own), before + 1);
    })
  );
});

const FRESH = {
  connections: {
    fresh: listConnectionsLive.handler({ fresh: true }),
    list: connections,
    read: "keyed::status",
  },
  services: {
    fresh: listServicesLive
      .handler({ fresh: true })
      .pipe(caller("connect::services::list", PAGE)),
    list: services,
    read: "notes::own",
  },
};

test.each(Object.entries(FRESH))(
  "a check of the %s the person asks for asks the worker, however new its last answer is",
  async (_name, { fresh, list, read }) => {
    const { count, exercise } = world(() => ({ after: 0, works: true }));
    await exercise(
      Effect.gen(function* anew() {
        yield* list;
        yield* answered;
        yield* TestClock.adjust("2 seconds");
        const before = count(read);
        yield* fresh;
        assert.equal(count(read), before + 1);
      })
    );
  }
);

const MENDED = {
  connections: {
    ...FRESH.connections,
    event: "connect::connections::on-changed",
    wrong: "cant_check",
  },
  services: {
    ...FRESH.services,
    event: "connect::accounts::on-checks-finished",
    wrong: "not_working",
  },
};

test.each(
  Object.entries(MENDED).flatMap(([name, each]) => [
    { ...each, name, restarts: false, what: "" },
    { ...each, name, restarts: true, what: " by a restart" },
  ])
)(
  "an open page learns within a minute that an error of the $name was mended$what, and the worker is asked again only while there is one",
  async ({ event, list, read, restarts, wrong }) => {
    const { called, count, exercise } = world((times) => ({
      after: 0,
      works: times > 0,
    }));
    await exercise(
      Effect.gen(function* mended() {
        yield* Effect.forkChild(retryMissedChecks);
        yield* list;
        yield* answered;
        assert.equal(yield* list, wrong);
        if (restarts) {
          yield* workersCameBack(new Set(["keyed", "notes"]));
        }
        called.length = 0;
        yield* TestClock.adjust("1 minute");
        yield* waitFor("the pages to be told", () => called.includes(event));
        assert.equal(yield* list, "working");
        const before = count(read);
        yield* TestClock.adjust("3 minutes");
        yield* answered;
        assert.equal(count(read), before);
      })
    );
  }
);

test.each([
  [
    "an account that got another key",
    linkNewKeyLive.handler({
      account: ADA,
      key: "another-key-of-ada",
      service: "slack",
    }),
  ],
  [
    "an account whose worker connected again",
    workersCameBack(new Set(["slack"])),
  ],
])(
  "a second look at %s meanwhile says nothing of it, and asks its service nothing",
  async (_what, act) => {
    const { exercise } = world(() => acting());
    await exercise(
      Effect.gen(function* meanwhile() {
        const { looks } = yield* InUse;
        yield* accounts;
        yield* answered;
        const [before] = looks;
        assert.ok(before !== undefined);
        yield* TestClock.adjust("10 seconds");
        yield* act;
        yield* accounts;
        yield* answered;
        const asked = checks();
        yield* TestClock.adjust("1 second");
        yield* waitFor("the first look to end", () => !looks.has(before));
        assert.equal(checks(), asked);
        assert.equal(yield* accounts, "checking");
        yield* lookEnds;
        assert.equal(yield* accounts, "slack");
      })
    );
  }
);

const PAGES_TOLD = "connect::accounts::on-checks-finished";
const back = workersCameBack(new Set(["slack", "keyed", "notes"]));

/** Whom Slack's worker acts as now. */
interface Acts {
  ids: readonly string[];
}

/** This many minutes go by, each with what connect does in it. */
const minutes = Effect.fnUntraced(function* minutes(count: number) {
  for (let minute = 0; minute < count; minute += 1) {
    yield* TestClock.adjust("1 minute");
    yield* answered;
    // The next round has begun once this one's is over.
    yield* Effect.promise(async () => {
      await setImmediate();
    });
    yield* answered;
  }
});

test("an open page learns within a minute that an unused account is used since its worker's restart", async () => {
  const acts: Acts = { ids: [] };
  const { called, exercise } = world(() => acting(...acts.ids));
  await exercise(
    Effect.gen(function* mended() {
      yield* toldThen;
      yield* lookEnds;
      assert.deepEqual(yield* told, { [ADA]: "slack" });
      yield* answered;
      yield* Effect.forkChild(retryMissedChecks);
      acts.ids = ["U0ADA"];
      yield* back;
      called.length = 0;
      yield* TestClock.adjust("1 minute");
      yield* waitFor("the page to be told", () => called.includes(PAGES_TOLD));
      assert.deepEqual(yield* told, { [ADA]: "fine" });
    })
  );
});

test("an open page learns that a used account is not since its worker's restart, whoever finds out", async () => {
  const acts: Acts = { ids: ["U0ADA"] };
  const { called, exercise } = world(() => acting(...acts.ids));
  await exercise(
    Effect.gen(function* broken() {
      assert.deepEqual(yield* toldThen, { [ADA]: "fine" });
      yield* answered;
      yield* TestClock.adjust("20 seconds");
      acts.ids = [];
      yield* back;
      called.length = 0;
      // As the scheduled round asks, which reads no list for a page.
      yield* usesNow(yield* accountsIncludingSteps());
      yield* lookEnds;
      yield* waitFor("the page to be told", () => called.includes(PAGES_TOLD));
      assert.deepEqual(yield* told, { [ADA]: "slack" });
    })
  );
});

test("an open page learns that by itself too", async () => {
  const acts: Acts = { ids: ["U0ADA"] };
  const { called, exercise } = world(() => acting(...acts.ids));
  await exercise(
    Effect.gen(function* broken() {
      assert.deepEqual(yield* toldThen, { [ADA]: "fine" });
      yield* answered;
      yield* Effect.forkChild(retryMissedChecks);
      acts.ids = [];
      yield* back;
      called.length = 0;
      yield* TestClock.adjust("1 minute");
      yield* waitFor("the page to be told", () => called.includes(PAGES_TOLD));
      assert.deepEqual(yield* told, { [ADA]: "checking" });
      yield* lookEnds;
      assert.deepEqual(yield* told, { [ADA]: "slack" });
    })
  );
});

test.each([
  ["when another account is asked about too", connects("bo")],
  ["after its restart", back],
])(
  "an account its worker doesn't act as any more %s is never said to be fine before a second look at it is over, however short a while ago the last one was",
  async (_when, change) => {
    const acts: Acts = { ids: [] };
    const { exercise } = world(() => acting(...acts.ids));
    await exercise(
      Effect.gen(function* soonAgain() {
        yield* toldThen;
        yield* lookEnds;
        acts.ids = ["U0ADA"];
        yield* TestClock.adjust("20 seconds");
        yield* toldThen;
        assert.deepEqual(yield* told, { [ADA]: "fine" });
        acts.ids = [];
        // Longer than a page that was told reads nothing new.
        yield* TestClock.adjust("20 seconds");
        yield* change;
        const seen = new Set<unknown>();
        for (let second = 0; second < 15; second += 1) {
          seen.add((yield* toldThen)[ADA]);
          yield* TestClock.adjust("1 second");
        }
        assert.deepEqual([...seen], ["checking", "slack"]);
      })
    );
  }
);

test("a second look that failed is none: the account is still Checking, and gets another", async () => {
  const { exercise, records } = world(() => acting());
  await exercise(
    Effect.gen(function* failing() {
      yield* toldThen;
      yield* TestClock.adjust("10 seconds");
      records.away = true;
      yield* lookEnds;
      records.away = false;
      assert.deepEqual(yield* told, { [ADA]: "checking" });
      yield* TestClock.adjust("20 seconds");
      yield* toldThen;
      yield* lookEnds;
      assert.deepEqual(yield* told, { [ADA]: "slack" });
    })
  );
});

const LISTS = {
  accounts: { later: "slack", list: accounts, read: WHO },
  connections: { later: "checking", list: connections, read: "keyed::status" },
  services: { later: "checking", list: services, read: "notes::own" },
};

test.each(Object.entries(LISTS))(
  "an error of the %s is asked about again only while a page read it within the last round of checks",
  async (_name, { later, list, read }) => {
    const { count, exercise } = world(() => ({ after: 0, works: false }));
    const asksIn = Effect.fnUntraced(function* asksIn(spent: number) {
      const before = count(read);
      yield* minutes(spent);
      return count(read) - before;
    });
    await exercise(
      Effect.gen(function* leaves() {
        yield* list;
        yield* answered;
        yield* lookEnds;
        yield* Effect.forkChild(retryMissedChecks);
        assert.ok((yield* asksIn(3)) >= 2);
        // The open page reads again with the round, so it is still there.
        yield* minutes(5);
        yield* list;
        yield* minutes(5);
        assert.ok((yield* asksIn(3)) >= 2);
        // It is closed.
        yield* minutes(4);
        assert.equal(yield* asksIn(20), 0);
        // What a worker's read said is let go of by then. An account found unused says so itself.
        assert.equal(yield* list, later);
      })
    );
  }
);

test("a round of checks has an open page read the installed workers again", async () => {
  const { called, exercise } = world(() => ({ after: 0, works: true }));
  await exercise(
    Effect.gen(function* round() {
      yield* checkAccountsLive.handler({});
      assert.ok(called.includes("connect::connections::on-changed"));
    })
  );
});

test.each([
  ["connections", LISTS.connections],
  ["services", LISTS.services],
])(
  "a worker of the %s that did not answer once is asked again while a page is open",
  async (_name, { list, read }) => {
    const { count, exercise } = world((times) =>
      times === 0 ? { after: 0 } : { after: 0, works: true }
    );
    await exercise(
      Effect.gen(function* missed() {
        yield* list;
        yield* waitFor("the question", () => count(read) === 1);
        yield* TestClock.adjust("4 seconds");
        yield* answered;
        assert.equal(yield* list, "cant_check");
        yield* Effect.forkChild(retryMissedChecks);
        yield* minutes(2);
        assert.equal(yield* list, "working");
      })
    );
  }
);

test.each([
  ["another worker", "harness"],
  ["the page", PAGE],
])(
  "a check of one account by %s says nothing of the other",
  async (_who, worker) => {
    const { count, exercise } = world((times) =>
      times === 0 ? acting("U0ADA", "U0BO") : { after: 3000, ids: [] }
    );
    await exercise(
      Effect.gen(function* checked() {
        yield* connects("bo");
        assert.deepEqual(yield* toldThen, { [ADA]: "fine", [BO]: "fine" });
        yield* TestClock.adjust("1 minute");
        const check = yield* Effect.forkChild(
          checkAccountLive
            .handler(at(ADA))
            .pipe(caller("connect::accounts::check", worker))
        );
        // The page's waits for the worker, and nobody else's does.
        yield* worker === PAGE
          ? waitFor("the question", () => count(WHO) === 2)
          : Fiber.join(check);
        assert.deepEqual(yield* told, { [ADA]: "checking", [BO]: "fine" });
      })
    );
  }
);

test("what a worker said with the copy of an earlier sign-in says nothing once the new one's is written", async () => {
  const { exercise, made } = world(() => acting("U0ADA"));
  const copy = "SLACK_ADA_EXAMPLE_COM_USER_TOKEN";
  await exercise(
    Effect.gen(function* between() {
      assert.deepEqual(yield* toldThen, { [ADA]: "fine" });
      made.refuseWrites.add(copy);
      // The account has the new key by then, and its copy the old one.
      yield* linkNewKeyLive
        .handler({ account: ADA, key: "another-key-of-ada", service: "slack" })
        .pipe(Effect.exit);
      assert.equal(made.secrets.get(copy), "key-of-ada");
      assert.deepEqual(yield* told, { [ADA]: "checking" });
      yield* answered;
      const { accounts: uses } = yield* InUse;
      assert.deepEqual(
        [...uses.values()].map((use) => use.said),
        ["used"]
      );
      made.refuseWrites.delete(copy);
      yield* syncDeclared();
      assert.equal(made.secrets.get(copy), "another-key-of-ada");
      assert.deepEqual(yield* told, { [ADA]: "checking" });
    })
  );
});

/** The states the list says of ada within so many seconds. */
const statesFor = Effect.fnUntraced(function* statesFor(seconds: number) {
  const seen = new Set<unknown>();
  for (let second = 0; second < seconds; second += 5) {
    seen.add((yield* toldThen)[ADA]);
    yield* TestClock.adjust("5 seconds");
  }
  return [...seen];
});

test.each([
  ["each account", undefined, "SLACK_ADA_EXAMPLE_COM_USER_TOKEN"],
  ["the default account", "SLACK_TEAM_COPY", "SLACK_TEAM_COPY"],
])(
  "an account found unused stays so with a new key until its copy is written, where %s has one",
  async (_whose, secret, copy) => {
    const { exercise, made } = world(
      () => acting(),
      secret === undefined ? {} : { secret }
    );
    await exercise(
      Effect.gen(function* refused() {
        yield* toldThen;
        yield* lookEnds;
        assert.deepEqual(yield* told, { [ADA]: "slack" });
        made.refuseWrites.add(copy);
        yield* linkNewKeyLive
          .handler({
            account: ADA,
            key: "another-key-of-ada",
            service: "slack",
          })
          .pipe(Effect.exit);
        assert.equal(made.secrets.get(copy), "key-of-ada");
        assert.deepEqual(yield* statesFor(120), ["slack"]);
        made.refuseWrites.delete(copy);
        yield* syncDeclared();
        assert.equal(made.secrets.get(copy), "another-key-of-ada");
        assert.deepEqual(yield* told, { [ADA]: "checking" });
      })
    );
  }
);

test("an account found unused stays so with another name", async () => {
  const { exercise } = world(() => acting());
  await exercise(
    Effect.gen(function* renamed() {
      yield* toldThen;
      yield* lookEnds;
      yield* renameAccountLive.handler({ ...at(ADA), to: "Office" });
      assert.deepEqual(yield* statesFor(120), ["slack"]);
    })
  );
});

test("no account is read each minute while every one is known to be used", async () => {
  const acts: Acts = { ids: ["U0ADA"] };
  const { called, count, exercise } = world(() => acting(...acts.ids));
  await exercise(
    Effect.gen(function* healthy() {
      yield* toldThen;
      called.length = 0;
      yield* followUses;
      assert.equal(count("state::list"), 0);
      yield* back;
      yield* followUses;
      assert.ok(count("state::list") > 0);
    })
  );
});

test("an answer that is too old counts for no account that is known to be used", async () => {
  const { exercise } = world(() => acting("U0ADA"));
  await exercise(
    Effect.gen(function* old() {
      yield* toldThen;
      const { accounts: known } = yield* InUse;
      const [use] = known.values();
      assert.ok(use);
      assert.equal(areUsed(known, "slack", use.saidAt + KNOWN_MS - 1), true);
      assert.equal(areUsed(known, "slack", use.saidAt + KNOWN_MS), false);
      assert.equal(areUsed(known, "another", use.saidAt + KNOWN_MS), true);
    })
  );
});

const COPY = "SLACK_ADA_EXAMPLE_COM_USER_TOKEN";
/** Ada gets another key, whose copy connect can't write or can't read back. */
const anotherKey = linkNewKeyLive
  .handler({ account: ADA, key: "another-key-of-ada", service: "slack" })
  .pipe(Effect.exit);

test.each([
  {
    after: ["U0ADA"],
    before: [],
    others: Effect.void,
    shown: "slack",
    what: "an account it showed as unused is used",
  },
  {
    after: ["U0ADA", "U0BO"],
    before: ["U0BO"],
    others: connects("bo"),
    shown: "slack",
    what: "an account it showed as unused is used, beside one that was all the time",
  },
  {
    after: [],
    before: ["U0ADA"],
    others: Effect.void,
    shown: "checking",
    what: "an account that was used is not used",
  },
])(
  "an open page learns within a minute that $what since its copy was written, which was after the page's last read",
  async ({ after, before, others, shown }) => {
    const acts: Acts = { ids: before };
    const { called, exercise, made } = world(() => acting(...acts.ids));
    await exercise(
      Effect.gen(function* written() {
        yield* others;
        yield* toldThen;
        yield* lookEnds;
        made.refuseWrites.add(COPY);
        yield* anotherKey;
        yield* toldThen;
        assert.equal((yield* told)[ADA], shown);
        yield* answered;
        made.refuseWrites.delete(COPY);
        acts.ids = after;
        yield* syncDeclared();
        assert.equal(made.secrets.get(COPY), "another-key-of-ada");
        called.length = 0;
        yield* Effect.forkChild(retryMissedChecks);
        yield* TestClock.adjust("1 minute");
        yield* waitFor("the page to be told", () =>
          called.includes(PAGES_TOLD)
        );
        yield* answered;
        yield* lookEnds;
        assert.equal((yield* told)[ADA], shown === "slack" ? "fine" : "slack");
      })
    );
  }
);

test("an account found unused is asked about anew too where its new copy could be read back only later", async () => {
  const { exercise, made } = world(() => acting());
  await exercise(
    Effect.gen(function* unconfirmed() {
      yield* toldThen;
      yield* lookEnds;
      made.afterWrite = (name) => {
        if (name === COPY) {
          made.refuseReads.add(COPY);
        }
      };
      yield* anotherKey;
      made.afterWrite = undefined;
      assert.equal(made.secrets.get(COPY), "another-key-of-ada");
      assert.deepEqual(yield* told, { [ADA]: "slack" });
      made.refuseReads.delete(COPY);
      yield* syncDeclared();
      assert.deepEqual(yield* told, { [ADA]: "checking" });
    })
  );
});

test("a default there and back is asked about anew, though the copy between could not be read back", async () => {
  const TEAM = "SLACK_TEAM_COPY";
  const { exercise, made } = world(() => acting("U0ADA", "U0BO"), {
    secret: TEAM,
  });
  await exercise(
    Effect.gen(function* thereAndBack() {
      yield* connects("bo");
      yield* setDefaultAccountLive.handler(at(ADA));
      assert.equal((yield* toldThen)[ADA], "fine");
      made.afterWrite = (name) => {
        if (name === TEAM) {
          made.refuseReads.add(TEAM);
        }
      };
      yield* setDefaultAccountLive.handler(at(BO)).pipe(Effect.exit);
      made.afterWrite = undefined;
      assert.equal(made.secrets.get(TEAM), "key-of-bo");
      made.refuseReads.delete(TEAM);
      yield* setDefaultAccountLive.handler(at(ADA));
      assert.equal((yield* told)[ADA], "checking");
    })
  );
});
