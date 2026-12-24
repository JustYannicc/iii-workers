// The poll behind patreon::on-membership, as changes() drives it, on a stand-in for connect and
// the test layer's state: what Patreon's answers make of a look (a starting point, a change, an
// answer that says nothing, a membership that cannot be read, a refusal), and what a held cursor
// asks again. The loop's own guarantees are changes()'s, tested in iii-effect-adapters; here only
// enough of them to show the event goes through it.
import assert from "node:assert/strict";

import {
  AccountNotFound,
  getAccount,
  request as connectRequest,
  UnknownService,
} from "connect/contracts";
import type { Answer } from "connect/testing";
import { Clock, Effect, Layer, Schema } from "effect";
import type { Result } from "effect";
import {
  CallFailed,
  call,
  defineFunction,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker, MemoryState } from "iii-effect";
import { PollFailed, RestartReason } from "iii-effect-adapters/changes";
import type { PollOutput } from "iii-effect-adapters/changes";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { MembershipEvent, onMembership } from "../src/events.ts";
import { membershipEvents, pollMemberships } from "../src/follow.ts";
import { identity, settled } from "./fixtures.ts";

/** The engine the event is raised through, as a test sets it. */
interface Engine {
  /** Codes the engine answers raises with, in turn, before it takes them. */
  readonly answers: string[];
  /** Memberships whose events the engine refuses (FORBIDDEN) every time. */
  readonly refusing: string[];
  /** How each raise was sent. */
  readonly dispatches: (string | undefined)[];
  /** What observers were handed. */
  readonly raised: MembershipEvent[];
  /** Raises of each event_id the engine was sent, taken or not. */
  readonly tries: Record<string, number>;
}

const failed = (code: string, functionId: string) =>
  Effect.fail(
    new CallFailed({ code, functionId, message: `the engine answered ${code}` })
  );

const changedFree = {
  "m-free": {
    currently_entitled_amount_cents: 300,
    patron_status: "active_patron",
    will_pay_amount_cents: 300,
  },
};

/** What Patreon answers, and the time. */
interface World {
  answer: Answer;
  now: number;
}

/** What a test changes about connect. */
interface Tuned {
  readonly given?: Parameters<typeof settled>[0];
  readonly state?: MemoryState;
  readonly noAccount?: boolean;
  /** connect does not know the service at the first question, as at a fresh start. */
  readonly accountFailsOnce?: boolean;
}

/**
 * One copy of the worker with the event and its poll as changes() serves them, on connect's
 * stand-in answering `world.answer`: something always observes, each raise goes through the
 * engine as `engine` says, and the clock is the world's, which never wakes the poll's own loop.
 */
const harness = (tuned: Tuned = {}) => {
  const world: World = {
    answer: identity(),
    now: Date.parse("2026-12-11T12:00:00Z"),
  };
  const engine: Engine = {
    answers: [],
    dispatches: [],
    raised: [],
    refusing: [],
    tries: {},
  };
  const requests: string[] = [];
  let askedForAccount = 0;
  const clock: Clock.Clock = {
    currentTimeMillis: Effect.sync(() => world.now),
    currentTimeMillisUnsafe: () => world.now,
    currentTimeNanos: Effect.sync(() => BigInt(world.now) * 1_000_000n),
    currentTimeNanosUnsafe: () => BigInt(world.now) * 1_000_000n,
    monotonicTimeNanos: Effect.sync(() => BigInt(world.now) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => BigInt(world.now) * 1_000_000n,
    sleep: () => Effect.never,
  };
  const connect = serve(
    implement(connectRequest, (sent) =>
      Effect.sync(() => {
        requests.push(sent.path);
        return {
          account: sent.account ?? "personal",
          body: world.answer.body,
          content_type: "application/json",
          headers: {},
          labels: [],
          status: world.answer.status,
        };
      })
    ),
    implement(getAccount, (input) => {
      askedForAccount += 1;
      if (tuned.accountFailsOnce === true && askedForAccount === 1) {
        return Effect.fail(
          new UnknownService({ known: [], service: input.service })
        );
      }
      if (tuned.noAccount === true) {
        return Effect.fail(
          new AccountNotFound({
            available: [],
            service: input.service,
            sign_in_url: `http://127.0.0.1:3111/connect/start?service=${input.service}`,
          })
        );
      }
      return Effect.succeed({
        account: input.account ?? "personal",
        account_id: "00000000-0000-4000-8000-000000000001",
        connected_at: "2026-01-01T00:00:00.000Z",
        default: input.account === undefined,
        identity: { id: "u1", name: "A Patron" },
        labels: [],
        scopes: [],
        service: input.service,
        services: [input.service],
        sign_in_url: `http://127.0.0.1:3111/connect/start?service=${input.service}`,
        status: "connected" as const,
      });
    }),
    // The poll alone, from a cursor the test gives, as changes() asks it.
    implement(pollOnce, ({ cursor }) =>
      pollMemberships(cursor).pipe(
        Effect.map(({ changes, restarted, said, ...rest }) => ({
          changes,
          cursor: rest.cursor,
          restarted,
          said,
        })),
        Effect.provideService(Clock.Clock, clock)
      )
    )
  );
  const raiseOf = (
    sent: { readonly payload: unknown },
    proceed: Effect.Effect<unknown, CallFailed>
  ) => {
    const event = Schema.decodeUnknownSync(MembershipEvent)(sent.payload);
    engine.tries[event.event_id] = (engine.tries[event.event_id] ?? 0) + 1;
    const answer = engine.refusing.includes(event.membership_id)
      ? "FORBIDDEN"
      : engine.answers.shift();
    // A TIMEOUT may come after the raise landed; a refusal never reaches anyone.
    if (answer === "TIMEOUT") {
      return Effect.andThen(proceed, failed(answer, onMembership.id));
    }
    if (answer !== undefined) {
      return failed(answer, onMembership.id);
    }
    return Effect.tap(proceed, () =>
      Effect.sync(() => {
        engine.raised.push(event);
      })
    );
  };
  const events = membershipEvents.layer.pipe(
    Layer.provide(Layer.succeed(Clock.Clock, clock))
  );
  const worker = Layer.mergeAll(connect, events).pipe(
    Layer.provide(settled({ poll_minutes: 60, ...tuned.given })),
    Layer.provideMerge(
      testLayer({
        intercept: (sent, proceed) => {
          if (sent.functionId !== onMembership.id) {
            return proceed;
          }
          engine.dispatches.push(sent.dispatch);
          return raiseOf(sent, proceed);
        },
        name: "patreon",
        observed: () => true,
        state: tuned.state ?? memoryState(),
      })
    )
  );
  /** Runs any effect on this copy's test worker. */
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(worker)));
  /** One look, as the poll's clock would make it, a minute after the last. */
  const lookOnce = async () => {
    world.now += 60_000;
    return await run(call(membershipEvents.spec, {}));
  };
  /** One look that answered: the one key's. */
  const look = async () => {
    const result = await lookOnce();
    assert.ok(result._tag === "Success", JSON.stringify(result));
    return only(result.success);
  };
  return { engine, look, lookOnce, requests, run, world };
};

/** The one key's look, out of what the poll answered. */
const only = (out: PollOutput) => {
  const [one] = out.looks ?? [];
  assert.ok(one !== undefined, JSON.stringify(out));
  return one;
};

// The poll alone, as changes() asks it, from a cursor the test gives.
const pollOnce = defineFunction({
  description: "Test: one poll of the memberships from a cursor.",
  error: PollFailed,
  id: "patreon::test-poll",
  input: Schema.Struct({ cursor: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({
    changes: Schema.Array(MembershipEvent),
    cursor: Schema.String,
    restarted: Schema.optionalKey(Schema.UndefinedOr(RestartReason)),
    said: Schema.optionalKey(Schema.UndefinedOr(Schema.Array(Schema.String))),
  }),
});

const success = <A extends object>(result: Result.Result<A, Error>) => {
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

const failureOf = <E extends Error>(result: Result.Result<object, E>) => {
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  return result.failure;
};

const changesOf = (raised: readonly MembershipEvent[]) =>
  raised.map(({ change, membership_id }) => `${membership_id}:${change}`);

test("the first look raises nothing; a change is raised once, through the engine, with what identifies it and nothing it costs", async () => {
  const { engine, look, run, world } = harness();
  const first = await look();
  assert.deepEqual(first.codes, ["starting_point"]);
  // Whose the record is, so it goes when the person removes that account.
  const owners = success(await run(membershipEvents.kept.owners));
  assert.deepEqual(
    owners.map(({ account }) => account),
    ["personal"]
  );
  world.answer = identity(true, changedFree);
  const changed = await look();
  assert.equal(changed.emitted, 1);
  const after = await look();
  assert.equal(after.emitted, 0);
  assert.deepEqual(changesOf(engine.raised), ["m-free:changed"]);
  assert.deepEqual(engine.dispatches, ["remote"]);
  const [event] = engine.raised;
  assert.ok(event !== undefined);
  assert.deepEqual(Object.keys(event).toSorted(), [
    "at",
    "change",
    "changed",
    "event_id",
    "membership_id",
    "patron_status",
  ]);
  assert.match(
    event.event_id,
    /^patreon:personal:membership:m-free:changed:[\da-f]{8}\.1$/u
  );
  // `changed` may name a facet ("amount") but carries no value; no key carries one either.
  assert.doesNotMatch(
    JSON.stringify(event),
    /"[a-z_]*(?:amount|cents|lifetime|name|email|tier|campaign)[a-z_]*":/u
  );
});

test("a refused raise stays due past raise_attempts under the same id, while the held look raises what changed meanwhile", async () => {
  const { engine, look, world } = harness({ given: { raise_attempts: 2 } });
  await look();
  engine.refusing.push("m-free");
  world.answer = identity(true, changedFree);
  const looks = [await look(), await look(), await look()];
  // Another membership ends while the cursor is held: asked again from it, the look raises that.
  world.answer = identity(true, {
    ...changedFree,
    "m-active": { patron_status: "former_patron" },
  });
  looks.push(await look());
  engine.refusing.length = 0;
  looks.push(await look(), await look());
  assert.deepEqual(
    looks.map(({ codes, emitted }) => [codes ?? [], emitted]),
    [
      [["raise_refused"], 0],
      [["raise_refused"], 0],
      [["raise_refused"], 0],
      [["raise_refused"], 1],
      [[], 1],
      [[], 0],
    ]
  );
  assert.deepEqual(changesOf(engine.raised), [
    "m-active:ended",
    "m-free:changed",
  ]);
  // Refused four times, past raise_attempts, then raised once under the same id.
  const id = engine.raised.find(
    ({ membership_id }) => membership_id === "m-free"
  )?.event_id;
  assert.ok(id !== undefined);
  // Two ids were ever tried: the change refused, then taken, never under a second id.
  assert.equal(Object.keys(engine.tries).length, 2);
  assert.equal(engine.tries[id], 5);
});

test("a raise that may have landed is raised again at the next look under the same id, and given up at raise_attempts, said with its id", async () => {
  const { engine, look, world } = harness({ given: { raise_attempts: 2 } });
  await look();
  world.answer = identity(true, changedFree);
  engine.answers.push("TIMEOUT", "TIMEOUT");
  const looks = [await look(), await look(), await look(), await look()];
  const [id] = Object.keys(engine.tries);
  assert.ok(id !== undefined);
  assert.deepEqual(
    looks.map(({ codes, gave_up }) => [codes ?? [], gave_up ?? []]),
    [
      [["raise_failed"], []],
      [["raise_failed"], []],
      [["gave_up"], [id]],
      [[], []],
    ]
  );
  assert.equal(engine.tries[id], 2);
  assert.deepEqual(engine.raised, []);
});

test("a first look says when the look before changes() left its record, and raises nothing", async () => {
  const { engine, look, run, world } = harness();
  success(
    await run(
      call(stateSet, {
        key: "followed/personal",
        scope: "patreon",
        value: { version: 3 },
      })
    )
  );
  const first = await look();
  world.answer = identity(true, changedFree);
  const second = await look();
  assert.deepEqual(first.said, [
    "old_look_records: delete followed/personal in patreon",
  ]);
  assert.equal(second.said, undefined);
  assert.equal(engine.raised.length, 1);
});

test("an answer without the memberships relationship fails the poll, and nothing ends", async () => {
  const { engine, look, lookOnce, world } = harness();
  await look();
  const full = identity();
  world.answer = {
    ...full,
    body: {
      ...full.body,
      data: { ...full.body.data, relationships: {} },
      included: [],
    },
  };
  const blind = failureOf(await lookOnce());
  assert.ok(blind instanceof PollFailed);
  assert.match(blind.reason, /without a memberships list/u);
  // A relationship without a list of data (links only, or null) is unread too.
  world.answer = {
    ...full,
    body: {
      ...full.body,
      data: {
        ...full.body.data,
        relationships: { memberships: { data: null } },
      },
      included: [],
    },
  };
  failureOf(await lookOnce());
  world.answer = identity();
  const back = await look();
  assert.equal(back.emitted, 0);
  assert.deepEqual(engine.raised, []);
});

test("a membership listed without its campaign is said unreadable and kept, not ended", async () => {
  const { engine, look, world } = harness();
  await look();
  const full = identity();
  world.answer = {
    ...full,
    body: {
      ...full.body,
      included: full.body.included.map((each) =>
        each.id === "101" && each.type === "campaign"
          ? { ...each, attributes: { ...each.attributes, url: null } }
          : each
      ),
    },
  };
  const looked = await look();
  assert.deepEqual(looked.codes, ["unreadable"]);
  world.answer = identity();
  const back = await look();
  assert.equal(back.codes, undefined);
  assert.deepEqual(engine.raised, []);
});

test("a membership the identity names but leaves out is said unreadable, not ended", async () => {
  const { engine, look, world } = harness();
  await look();
  const full = identity();
  world.answer = {
    ...full,
    body: {
      ...full.body,
      included: full.body.included.filter(
        (each) => !(each.id === "m-active" && each.type === "member")
      ),
    },
  };
  const looked = await look();
  assert.deepEqual(looked.codes, ["unreadable"]);
  world.answer = identity();
  await look();
  assert.deepEqual(engine.raised, []);
});

test("a status Patreon does not document reaches the event as null, and the look says so", async () => {
  const { engine, look, world } = harness();
  await look();
  world.answer = identity(true, {
    "m-free": { patron_status: "paused_patron" },
  });
  const unknown = await look();
  assert.deepEqual(unknown.said, ["unknown_status:1"]);
  assert.equal(engine.raised.length, 1);
  assert.equal(engine.raised[0]?.patron_status, null);
});

test("Patreon refusing fails the poll so the clock backs off, and what changed meanwhile arrives once after", async () => {
  const { engine, look, lookOnce, world } = harness();
  await look();
  world.answer = {
    body: { errors: [{ title: "Too Many Requests" }] },
    status: 429,
  };
  const refused = failureOf(await lookOnce());
  assert.ok(refused instanceof PollFailed);
  assert.match(refused.reason, /429/u);
  world.answer = identity(true, changedFree);
  await look();
  await look();
  assert.deepEqual(changesOf(engine.raised), ["m-free:changed"]);
});

test("without a connected account the poll fails and Patreon is asked nothing", async () => {
  const { lookOnce, requests } = harness({ noAccount: true });
  const failure = failureOf(await lookOnce());
  assert.ok(failure instanceof PollFailed);
  assert.match(failure.reason, /AccountNotFound/u);
  assert.deepEqual(requests, []);
});

test("connect not knowing Patreon yet fails the poll, and the next look starts", async () => {
  const { look, lookOnce } = harness({ accountFailsOnce: true });
  const failure = failureOf(await lookOnce());
  assert.ok(failure instanceof PollFailed);
  assert.match(failure.reason, /does not know Patreon/u);
  const started = await look();
  assert.deepEqual(started.codes, ["starting_point"]);
});

test("poll_minutes 0 looks at nothing: Patreon is asked nothing, and nothing is raised", async () => {
  const { engine, lookOnce, requests, world } = harness({
    given: { poll_minutes: 0 },
  });
  const first = success(await lookOnce());
  world.answer = identity(true, changedFree);
  const second = success(await lookOnce());
  assert.deepEqual([first.looks, second.looks], [[], []]);
  assert.deepEqual(requests, []);
  assert.deepEqual(engine.raised, []);
});

test("the reset clears the records, and the next look starts again from now", async () => {
  const { engine, look, run, world } = harness();
  await look();
  const cleared = success(await run(call(membershipEvents.reset, {})));
  assert.equal(cleared.cleared.length, 2);
  world.answer = identity(true, changedFree);
  const started = await look();
  assert.deepEqual(started.codes, ["starting_point"]);
  assert.deepEqual(engine.raised, []);
});

test("asked again from a held cursor, the poll finds the same changes under the same ids, whenever asked, in every copy", async () => {
  const one = harness();
  const other = harness();
  const start = success(await one.run(call(pollOnce, {})));
  for (const copy of [one, other]) {
    copy.world.answer = identity(true, {
      ...changedFree,
      "m-active": { patron_status: "declined_patron" },
    });
  }
  const once = success(await one.run(call(pollOnce, { cursor: start.cursor })));
  one.world.now += 6 * 3_600_000;
  const again = success(
    await one.run(call(pollOnce, { cursor: start.cursor }))
  );
  const elsewhere = success(
    await other.run(call(pollOnce, { cursor: start.cursor }))
  );
  const ids = [once, again, elsewhere].map(({ changes }) =>
    changes.map(({ event_id }) => event_id)
  );
  assert.equal(ids[0]?.length, 2);
  assert.deepEqual(ids[1], ids[0]);
  assert.deepEqual(ids[2], ids[0]);
});

test("another account's cursor starts again from now; one this version cannot read fails the poll, naming the reset", async () => {
  const { run, world } = harness();
  const start = success(await run(call(pollOnce, {})));
  world.answer = identity(true, changedFree);
  const elsewhere = success(
    await run(
      call(pollOnce, {
        cursor: start.cursor.replace(
          '"account":"personal"',
          '"account":"other"'
        ),
      })
    )
  );
  assert.equal(elsewhere.restarted, "account_changed");
  assert.deepEqual(elsewhere.changes, []);
  const unreadable = failureOf(
    await run(call(pollOnce, { cursor: "{ not a cursor" }))
  );
  assert.ok(unreadable instanceof PollFailed);
  assert.match(unreadable.reason, /patreon::on-membership::poll::reset/u);
});
