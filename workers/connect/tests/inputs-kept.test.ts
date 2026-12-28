// What connect keeps of the inputs given for one person goes: at its hour, by a timer or the regular
// look, however often the store or the engine's state did not answer before; and connect deletes only
// what it noted as its own, and nothing while an account does not read.
import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { stateGet, stateSet, stateTake } from "iii-effect/state";
import { test } from "vitest";

import { keyOf, updateAccount } from "../src/accounts.ts";
import {
  checkAccountsLive,
  removeAccountLive,
  requestLive,
} from "../src/functions.ts";
import { removeInputLive } from "../src/input-functions.ts";
import { aheadSecret, inputSecret } from "../src/input-names.ts";
import { dropPast, lookThroughInputs, resumeAhead } from "../src/input-over.ts";
import { inputFor, keptFor } from "../src/inputs-ahead.ts";
import { deleteUnnamed, noteKept, whileHeld } from "../src/inputs-kept.ts";
import { withInput } from "../src/inputs.ts";
import { registerServiceLive } from "../src/services.ts";
import {
  ADA,
  anHourLater,
  as,
  ask,
  BO,
  FOR_BO,
  give,
  KEPT,
  main,
  posted,
  provider,
  record,
  saidNo,
  send,
  shown,
  tasks,
  world,
} from "./inputs-ahead-world.ts";

type World = ReturnType<typeof world>;

/** Asked for Bo and given. */
const given = Effect.gen(function* givenForBo() {
  yield* ask(BO);
  yield* give(FOR_BO, BO.id);
});

/** An earlier connect writes the account back without what it does not know. */
const forget = ({ made }: World) => {
  made.changeAccount(
    "tasks",
    "main",
    ({ inputs_ahead: _ahead, ...rest }) => rest
  );
};

const noted = ({ made }: World) => made.records("connect.inputs-kept").length;

/** The clock set to now, so that sign-ins hold, and moved by the test alone from then on. */
const onItsOwnClock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(TestClock.setTime(Date.now()), effect).pipe(
    Effect.provide(TestClock.layer())
  );

/** The next regular look, ten minutes on. */
const nextLook = Effect.andThen(
  TestClock.adjust("10 minutes"),
  lookThroughInputs
);

/** An account's record in the engine's state. */
const recordOf = (account: string) => ({
  key: keyOf("tasks", account),
  scope: "connect.accounts",
});
/** As a newer connect may have written an account: this one does not read it. */
const UNREAD = { status: "new" };

test("a value nobody used is deleted by itself an hour after it was given", async () => {
  const at = world();
  const kept = await at.run(
    Effect.gen(function* hour() {
      const gone = yield* Deferred.make<true>();
      at.made.afterRemove = (name) => {
        if (name === KEPT) {
          Effect.runSync(Deferred.succeed(gone, true));
        }
      };
      yield* given;
      yield* TestClock.adjust("59 minutes");
      const before = at.made.secrets.has(KEPT);
      yield* TestClock.adjust("2 minutes");
      yield* Deferred.await(gone);
      return before;
    }).pipe(onItsOwnClock)
  );
  assert.equal(kept, true);
  assert.equal(at.made.secrets.has(KEPT), false);
});

test("the timer is set again at a start, also when the store does not list", async () => {
  const at = world();
  await at.run(
    Effect.gen(function* started() {
      yield* given;
      const gone = yield* Deferred.make<true>();
      at.made.listsDown = true;
      yield* Effect.gen(function* restarted() {
        // A clock of its own: the timer of the connect before is not on it.
        yield* TestClock.setTime(Date.now());
        yield* resumeAhead;
        assert.ok(at.made.secrets.has(KEPT));
        at.made.afterRemove = () => {
          Effect.runSync(Deferred.succeed(gone, true));
        };
        yield* TestClock.adjust("61 minutes");
        yield* Deferred.await(gone);
      }).pipe(Effect.provide(TestClock.layer()));
    })
  );
  assert.equal(at.made.secrets.has(KEPT), false);
});

test("what the store did not delete is tried again at every look until it is gone", async () => {
  const at = world();
  const seen = await at.run(
    Effect.gen(function* silent() {
      yield* given;
      yield* anHourLater(at.made);
      at.made.refuseRemoves.add(KEPT);
      yield* dropPast(yield* record);
      const row = yield* record;
      yield* nextLook;
      yield* nextLook;
      const still = at.made.secrets.has(KEPT);
      at.made.refuseRemoves.delete(KEPT);
      yield* nextLook;
      return { row, still };
    }).pipe(onItsOwnClock)
  );
  assert.equal(seen.row.inputs_ahead, undefined);
  assert.equal(seen.still, true);
  assert.equal(at.made.secrets.has(KEPT), false);
  assert.equal(noted(at), 0);
});

test("the scheduled check is what looks: it ends one that is over, and deletes it once the store does", async () => {
  const at = world();
  const seen = await at.run(
    Effect.gen(function* scheduled() {
      yield* given;
      yield* anHourLater(at.made);
      at.made.refuseRemoves.add(KEPT);
      yield* checkAccountsLive.handler({});
      const row = yield* record;
      const still = at.made.secrets.has(KEPT);
      at.made.refuseRemoves.delete(KEPT);
      yield* TestClock.adjust("10 minutes");
      yield* checkAccountsLive.handler({});
      return { row, still };
    }).pipe(onItsOwnClock)
  );
  assert.equal(seen.row.inputs_ahead, undefined);
  assert.equal(seen.still, true);
  assert.equal(at.made.secrets.has(KEPT), false);
  assert.equal(noted(at), 0);
});

test("the look ends what no timer ended", async () => {
  const at = world();
  await at.run(
    Effect.gen(function* missed() {
      yield* given;
      yield* anHourLater(at.made);
      yield* lookThroughInputs;
      assert.equal((yield* record).inputs_ahead, undefined);
    })
  );
  assert.equal(at.made.secrets.has(KEPT), false);
});

test("it goes at its hour also once its service is not registered any more", async () => {
  const at = world();
  await at.run(
    Effect.gen(function* unregistered() {
      yield* given;
      yield* anHourLater(at.made);
      at.made.lose("connect.services");
      yield* lookThroughInputs;
    })
  );
  assert.equal(at.made.secrets.has(KEPT), false);
});

test("only what connect noted is deleted, whatever a secret is called", async () => {
  const at = world();
  const theirs = ["INPUTFOR__MY_OWN", aheadSecret("tasks", "gone", "password")];
  await at.run(
    Effect.gen(function* others() {
      for (const name of theirs) {
        at.made.secrets.set(name, "somebody else's");
      }
      at.made.readersOf.set("INPUTFOR__MY_OWN", ["another-worker"]);
      yield* given;
      yield* resumeAhead;
      yield* nextLook;
    }).pipe(onItsOwnClock)
  );
  assert.deepEqual(
    theirs.filter((name) => !at.made.secrets.has(name)),
    []
  );
  assert.ok(at.made.secrets.has(KEPT), "what an account names stays");
});

test("a value whose account forgot it, as an earlier connect leaves it, is deleted at a later look", async () => {
  const at = world();
  const young = await at.run(
    Effect.gen(function* forgotten() {
      yield* given;
      forget(at);
      // Another connect may be about to say so on the account.
      yield* lookThroughInputs;
      const kept = at.made.secrets.has(KEPT);
      yield* nextLook;
      return kept;
    }).pipe(onItsOwnClock)
  );
  assert.equal(young, true);
  assert.equal(at.made.secrets.has(KEPT), false);
  assert.equal(noted(at), 0);
});

test("while an account does not read, nothing is taken for left behind", async () => {
  const at = world();
  const seen = await at.run(
    Effect.gen(function* unread() {
      yield* given;
      const stored = at.state(stateGet.id, recordOf("main"))?.value;
      // The very account that names it, then any other.
      at.state(stateSet.id, { ...recordOf("main"), value: UNREAD });
      yield* nextLook;
      const itself = at.made.secrets.has(KEPT);
      at.state(stateSet.id, { ...recordOf("main"), value: stored });
      forget(at);
      at.state(stateSet.id, { ...recordOf("other"), value: UNREAD });
      yield* nextLook;
      const another = at.made.secrets.has(KEPT);
      // Once every account reads again, it goes.
      at.state(stateTake.id, recordOf("other"));
      yield* nextLook;
      return { another, itself };
    }).pipe(onItsOwnClock)
  );
  assert.deepEqual(seen, { another: true, itself: true });
  assert.equal(at.made.secrets.has(KEPT), false);
});

test("what a clock that was ahead noted counts as over once it is set right, whatever one delete did", async () => {
  const at = world();
  const certificate = inputSecret("tasks", "main", "certificate");
  const seen = await at.run(
    Effect.gen(function* setRight() {
      const right = Date.now();
      yield* TestClock.setTime(right + 30 * 24 * 60 * 60 * 1000);
      yield* given;
      // One for nobody that no account names, noted at that time too.
      at.made.secrets.set(certificate, "the-certificate-01234");
      yield* noteKept({
        input: "tasks:certificate",
        isForOne: false,
        record: yield* record,
      });
      yield* TestClock.setTime(right);
      at.made.refuseRemoves.add(KEPT);
      const before = provider.apiCalls.length;
      // By its handler: a call would be answered on the real clock.
      const sent = yield* Effect.exit(
        requestLive.handler({
          ...main,
          body: { password: inputFor("password", BO.id) },
          method: "POST",
          params: { user: BO.id },
          path: "/api/users/{user}",
        })
      );
      at.made.refuseRemoves.clear();
      yield* nextLook;
      return { posted: posted(before), row: yield* record, sent };
    }).pipe(onItsOwnClock)
  );
  assert.match(saidNo(seen.sent), /ask for it first/u);
  assert.deepEqual(seen.posted, []);
  assert.equal(seen.row.inputs_ahead, undefined);
  assert.equal(at.made.secrets.has(KEPT), false);
  assert.equal(at.made.secrets.has(certificate), false);
  assert.equal(noted(at), 0);
});

test("a clock that is set back by a few seconds ends nothing", async () => {
  const at = world();
  const kept = await at.run(
    Effect.gen(function* setBack() {
      const right = Date.now();
      yield* TestClock.setTime(right + 5000);
      yield* given;
      yield* TestClock.setTime(right);
      yield* lookThroughInputs;
      return yield* shown;
    }).pipe(onItsOwnClock)
  );
  assert.equal(kept[0]?.given, true);
  assert.ok(at.made.secrets.has(KEPT));
});

/** Six looks: past the hour a value for one person can be used. */
const pastItsHour = Effect.forEach([1, 2, 3, 4, 5, 6], () => nextLook);

test("past its hour a value goes though no account of the suite reads, also after a delete that failed", async () => {
  const at = world();
  const seen = await at.run(
    Effect.gen(function* unread() {
      yield* given;
      at.state(stateSet.id, { ...recordOf("main"), value: UNREAD });
      at.state(stateSet.id, { ...recordOf("other"), value: UNREAD });
      yield* Effect.forEach([1, 2, 3, 4, 5], () => nextLook);
      const within = at.made.secrets.has(KEPT);
      at.made.refuseRemoves.add(KEPT);
      yield* nextLook;
      const refused = at.made.secrets.has(KEPT);
      at.made.refuseRemoves.clear();
      yield* nextLook;
      return { refused, within };
    }).pipe(onItsOwnClock)
  );
  assert.deepEqual(seen, { refused: true, within: true });
  assert.equal(at.made.secrets.has(KEPT), false);
  assert.equal(noted(at), 0);
});

test("a delete that failed when its time came does not begin the hour anew", async () => {
  const at = world();
  await at.run(
    Effect.gen(function* failed() {
      yield* given;
      at.made.refuseRemoves.add(KEPT);
      yield* pastItsHour;
      at.state(stateSet.id, { ...recordOf("other"), value: UNREAD });
      at.made.refuseRemoves.clear();
      yield* nextLook;
    }).pipe(onItsOwnClock)
  );
  assert.equal(at.made.secrets.has(KEPT), false);
});

test("an input for nobody that is left behind still waits until every account reads", async () => {
  const at = world();
  const certificate = inputSecret("tasks", "main", "certificate");
  await at.run(
    Effect.gen(function* left() {
      yield* give("the-certificate-01234", undefined, "certificate");
      at.made.refuseRemoves.add(certificate);
      yield* send({ certificate: { $input: "certificate" } });
      at.made.refuseRemoves.clear();
      at.state(stateSet.id, { ...recordOf("other"), value: UNREAD });
      yield* pastItsHour;
      assert.ok(at.made.secrets.has(certificate));
      at.state(stateTake.id, recordOf("other"));
      yield* nextLook;
    }).pipe(onItsOwnClock)
  );
  assert.equal(at.made.secrets.has(certificate), false);
});

test("one given again while a look is on its way is judged by its new note", async () => {
  const at = world();
  await at.run(
    Effect.gen(function* again() {
      yield* given;
      // Its hour is over, and the store did not delete it then: the note stays.
      at.made.refuseRemoves.add(KEPT);
      yield* TestClock.adjust("61 minutes");
      at.made.refuseRemoves.clear();
      assert.equal(noted(at), 1);
      const row = yield* record;
      const look = yield* Effect.gen(function* held() {
        const looking = yield* Effect.forkDetach(deleteUnnamed);
        // It has read its list and waits for the suite, while another connect keeps a new one.
        yield* TestClock.adjust("1 second");
        yield* noteKept({
          input: "tasks:password",
          isForOne: true,
          record: row,
        });
        at.made.secrets.set(KEPT, keptFor(BO.id, "the-second-password-01"));
        return looking;
      }).pipe(whileHeld("tasks"));
      yield* Fiber.join(look);
    }).pipe(onItsOwnClock)
  );
  assert.match(at.made.secrets.get(KEPT) ?? "", /second/u);
});

test("an input for nobody that is given again is noted anew where a note was left, until the account says so", async () => {
  const at = world();
  const certificate = inputSecret("tasks", "main", "certificate");
  await at.run(
    Effect.gen(function* renewed() {
      yield* give("the-certificate-01234", undefined, "certificate");
      at.made.refuseRemoves.add(certificate);
      yield* send({ certificate: { $input: "certificate" } });
      at.made.refuseRemoves.clear();
      yield* TestClock.adjust("10 minutes");
      yield* give("the-certificate-56789", undefined, "certificate");
      // As another connect finds it that looks before this one has written the account.
      at.made.changeAccount(
        "tasks",
        "main",
        ({ inputs: _none, ...stored }) => stored
      );
      yield* lookThroughInputs;
    }).pipe(onItsOwnClock)
  );
  assert.match(at.made.secrets.get(certificate) ?? "", /56789/u);
});

test("a secret an answer brings is kept though its note could not be renewed", async () => {
  const at = world();
  const certificate = inputSecret("tasks", "main", "certificate");
  const row = await at.run(
    Effect.gen(function* brought() {
      const captures = [
        { field: "email", input: "certificate", path: "/api/me" },
      ];
      yield* registerServiceLive
        .handler({ ...tasks, api: { ...tasks.api, captures } })
        .pipe(as("tasks"));
      at.elsewhere.notesDown = true;
      yield* requestLive.handler({ ...main, method: "GET", path: "/api/me" });
      at.elsewhere.notesDown = false;
      return yield* record;
    })
  );
  assert.match(at.made.secrets.get(certificate) ?? "", /@example\.com/u);
  assert.deepEqual(row.inputs, ["tasks:certificate"]);
});

test("the same holds for one that an answer brings again", async () => {
  const at = world();
  const certificate = inputSecret("tasks", "main", "certificate");
  await at.run(
    Effect.gen(function* brought() {
      const captures = [
        { field: "email", input: "certificate", path: "/api/me" },
      ];
      yield* registerServiceLive
        .handler({ ...tasks, api: { ...tasks.api, captures } })
        .pipe(as("tasks"));
      yield* give("the-certificate-01234", undefined, "certificate");
      at.made.refuseRemoves.add(certificate);
      yield* send({ certificate: { $input: "certificate" } });
      at.made.refuseRemoves.clear();
      yield* TestClock.adjust("10 minutes");
      // By its handler: a call would be answered on the real clock.
      yield* requestLive.handler({ ...main, method: "GET", path: "/api/me" });
      at.made.changeAccount(
        "tasks",
        "main",
        ({ inputs: _none, ...stored }) => stored
      );
      yield* lookThroughInputs;
    }).pipe(onItsOwnClock)
  );
  assert.match(at.made.secrets.get(certificate) ?? "", /@example\.com/u);
});

test("a used value, or a removed account's, that the store did not delete is tried again", async () => {
  const at = world();
  const certificate = inputSecret("tasks", "main", "certificate");
  await at.run(
    Effect.gen(function* used() {
      yield* given;
      at.made.refuseRemoves.add(KEPT);
      yield* send({ password: inputFor("password", BO.id) });
      assert.ok(at.made.secrets.has(KEPT));
      at.made.refuseRemoves.clear();
      yield* nextLook;
      assert.equal(at.made.secrets.has(KEPT), false);

      yield* give("the-certificate-01234", undefined, "certificate");
      at.made.refuseRemoves.add(certificate);
      yield* removeAccountLive.handler(main);
      assert.ok(at.made.secrets.has(certificate));
      at.made.refuseRemoves.clear();
      yield* nextLook;
    }).pipe(onItsOwnClock)
  );
  assert.equal(at.made.secrets.has(certificate), false);
  assert.equal(noted(at), 0);
});

test("an input noted as left behind and given again is the account's own", async () => {
  const at = world();
  const certificate = inputSecret("tasks", "main", "certificate");
  await at.run(
    Effect.gen(function* again() {
      yield* give("the-certificate-01234", undefined, "certificate");
      at.made.refuseRemoves.add(certificate);
      yield* send({ certificate: { $input: "certificate" } });
      at.made.refuseRemoves.clear();
      assert.equal(noted(at), 1);
      yield* give("the-certificate-56789", undefined, "certificate");
      yield* nextLook;
    }).pipe(onItsOwnClock)
  );
  assert.match(at.made.secrets.get(certificate) ?? "", /56789/u);
  assert.equal(noted(at), 0);
});

const LOST = {
  "another may read it": ({ made }: World) => {
    made.readersOf.set(KEPT, ["another-worker"]);
  },
  "it is gone": ({ made }: World) => {
    made.secrets.delete(KEPT);
  },
  "it is somebody else's": ({ made }: World) => {
    made.secrets.set(KEPT, JSON.stringify({ for: ADA.id, value: "x" }));
  },
};

test.each(Object.entries(LOST))(
  "one the account says is given and no request could carry is asked for again: %s",
  async (_why, change) => {
    const at = world();
    const before = provider.apiCalls.length;
    const seen = await at.run(
      Effect.gen(function* lost() {
        yield* given;
        change(at);
        const refused = yield* Effect.exit(
          send({ password: inputFor("password", BO.id) })
        );
        const again = yield* ask(BO);
        const row = yield* shown;
        const left = at.made.secrets.has(KEPT);
        yield* give(FOR_BO, BO.id);
        const answer = yield* send({ password: inputFor("password", BO.id) });
        return { again, answer, left, refused, row };
      })
    );
    assert.match(saidNo(seen.refused), /ask for it first/u);
    assert.equal(seen.again.status, "asked");
    assert.equal(seen.row[0]?.given, undefined);
    assert.equal(seen.left, false);
    assert.equal(seen.answer.status, 200);
    assert.equal(posted(before).length, 1);
  }
);

test("the same holds for an input for nobody, and a store that does not answer is no reason to ask", async () => {
  const at = world();
  const certificate = { input: "certificate" };
  const seen = await at.run(
    Effect.gen(function* plain() {
      yield* give("the-certificate-01234", undefined, "certificate");
      at.made.readsDown = true;
      const silent = yield* Effect.exit(ask(undefined, certificate));
      at.made.readsDown = false;
      const there = yield* ask(undefined, certificate);
      at.made.secrets.delete(inputSecret("tasks", "main", "certificate"));
      const again = yield* ask(undefined, certificate);
      return { after: yield* record, again, silent, there };
    })
  );
  assert.match(saidNo(seen.silent), /ServiceUnavailable/u);
  assert.equal(seen.there.status, "given");
  assert.equal(seen.again.status, "asked");
  assert.deepEqual(seen.after.inputs, []);
});

test("an ask waits while the person deletes what was given, and is not told that it is there", async () => {
  const at = world();
  const seen = await at.run(
    Effect.gen(function* meanwhile() {
      yield* given;
      const deleting = yield* Deferred.make<true>();
      at.made.whileRemoving = () =>
        Deferred.succeed(deleting, true).pipe(
          Effect.andThen(Effect.repeat(Effect.yieldNow, { times: 500 })),
          Effect.asVoid
        );
      const deletes = yield* Effect.forkChild(
        removeInputLive.handler({ ...main, input: "password" })
      );
      yield* Deferred.await(deleting);
      const asked = yield* ask(BO);
      yield* Fiber.join(deletes);
      return { asked, row: yield* shown };
    })
  );
  assert.equal(seen.asked.status, "asked");
  assert.equal(seen.row.length, 1);
  assert.equal(seen.row[0]?.given, undefined);
  assert.equal(at.made.secrets.has(KEPT), false);
});

test("Delete works without the store's manager token, also where nothing was given before", async () => {
  const at = world();
  await at.run(
    Effect.gen(function* tokenless() {
      yield* given;
      at.made.noManagerToken = true;
      yield* removeInputLive.handler({ ...main, input: "password" });
      assert.equal((yield* record).inputs_ahead, undefined);
    })
  );
  assert.equal(at.made.secrets.has(KEPT), false);
  assert.equal(noted(at), 0);
});

test("a store that cannot say what it holds is asked to delete all the same", async () => {
  const at = world();
  await at.run(
    Effect.gen(function* unsaid() {
      yield* given;
      at.made.readsDown = true;
      yield* removeInputLive.handler({ ...main, input: "password" });
    })
  );
  assert.equal(at.made.secrets.has(KEPT), false);
});

test("a note whose secret was never written goes at the next look, without the token too", async () => {
  const at = world();
  await at.run(
    Effect.gen(function* unwritten() {
      at.made.noManagerToken = true;
      yield* noteKept({
        input: "tasks:password",
        isForOne: true,
        record: yield* record,
      });
      assert.equal(noted(at), 1);
      yield* nextLook;
    }).pipe(onItsOwnClock)
  );
  assert.equal(noted(at), 0);
});

test("an account of another service that does not read holds up no clean-up", async () => {
  const at = world();
  await at.run(
    Effect.gen(function* elsewhere() {
      yield* given;
      at.state(stateSet.id, {
        key: keyOf("notes", "main"),
        scope: "connect.accounts",
        value: { ...UNREAD, service: "notes" },
      });
      yield* anHourLater(at.made);
      at.made.refuseRemoves.add(KEPT);
      yield* dropPast(yield* record);
      assert.equal(noted(at), 1);
      at.made.refuseRemoves.clear();
      yield* nextLook;
    }).pipe(onItsOwnClock)
  );
  assert.equal(at.made.secrets.has(KEPT), false);
  assert.equal(noted(at), 0);
});

/** `password` as it was given before its service said that it is for one person. */
const OLD = inputSecret("tasks", "main", "password");
const givenBefore = (at: World) =>
  Effect.gen(function* before() {
    at.made.secrets.set(OLD, "from before");
    yield* updateAccount(yield* record, (current) =>
      withInput(current, "tasks:password")
    );
  });

const ENDS = {
  ask: ask(BO),
  delete: removeInputLive.handler({ ...main, input: "password" }),
  look: lookThroughInputs,
  remove: removeAccountLive.handler(main),
};

test("once its value is deleted the account does not go on saying that it is given", async () => {
  const at = world();
  const seen = await at.run(
    Effect.gen(function* halfway() {
      yield* given;
      // Both at once, as a connect stopped in between leaves them.
      at.made.secrets.set(OLD, "from before");
      at.made.changeAccount("tasks", "main", (stored) => ({
        ...stored,
        inputs: ["tasks:password"],
      }));
      at.made.refuseRemoves.add(OLD);
      assert.equal((yield* record).inputs_ahead?.[0]?.given, true);
      const exit = yield* Effect.exit(
        removeInputLive.handler({ ...main, input: "password" })
      );
      return { exit, row: yield* record, told: at.told.at(-1) };
    })
  );
  // The person hears that not all of it went, and the older one is still theirs to delete.
  assert.match(saidNo(seen.exit), /ServiceUnavailable/u);
  assert.equal(at.made.secrets.has(KEPT), false);
  assert.equal(seen.row.inputs_ahead, undefined);
  assert.deepEqual(seen.row.inputs, ["tasks:password"]);
  assert.equal(seen.told, "not_given");
});

test.each(Object.entries(ENDS))(
  "an input that became one for one person leaves nothing of what was given before: %s",
  async (_how, end) => {
    const at = world();
    await at.run(
      Effect.gen(function* became() {
        yield* givenBefore(at);
        yield* end;
      })
    );
    assert.equal(at.made.secrets.has(OLD), false);
    assert.doesNotMatch(
      JSON.stringify(at.made.records("connect.accounts")),
      /"inputs":\["tasks:password"\]/u
    );
  }
);

test("asked again for the same one, the ask before stands, and only a refusal is new", async () => {
  const at = world();
  const seen = await at.run(
    Effect.gen(function* twice() {
      const first = yield* ask(BO);
      yield* TestClock.adjust("20 minutes");
      const second = yield* ask(BO);
      const told = [...at.told];
      const refused = yield* ask(BO, { refused: true });
      return { first, refused, second, told };
    }).pipe(onItsOwnClock)
  );
  assert.equal(seen.second.status, "asked");
  assert.equal(seen.second.until, seen.first.until);
  assert.deepEqual(seen.told, ["asked"]);
  assert.equal(
    Date.parse(seen.refused.until ?? "") - Date.parse(seen.first.until ?? ""),
    20 * 60 * 1000
  );
});

test("one that lasts is asked for anew only once the service refused it, and works until then", async () => {
  const at = world();
  const lasting = { input: "signature" };
  const seen = await at.run(
    Effect.gen(function* lasts() {
      yield* give("the-signature-0123", undefined, "signature");
      const there = yield* ask(undefined, lasting);
      const refused = yield* ask(undefined, { ...lasting, refused: true });
      const after = yield* record;
      yield* give("the-signature-4567", undefined, "signature");
      const next = yield* ask(undefined, lasting);
      return { after, next, refused, there };
    })
  );
  assert.equal(seen.there.status, "given");
  assert.equal(seen.refused.status, "asked");
  assert.deepEqual(seen.after.inputs, ["tasks:signature"]);
  assert.equal(seen.after.inputs_ahead?.[0]?.refused, true);
  assert.equal(seen.next.status, "given");
});
