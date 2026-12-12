// Following memberships: what changed between the record and a look, with event ids that say
// which occurrence a change is; and the check that raises each change at least once and records
// by compare-and-set, with connect, the event's observers and iii's state standing in.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AccountNotFound,
  getAccount,
  request as connectRequest,
  UnknownService,
} from "connect/contracts";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Schema, Struct } from "effect";
import { TestClock } from "effect/testing";
import {
  CallFailed,
  call,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker, MemoryState } from "iii-effect";
import { stateGet, stateSet, stateTake } from "iii-effect/state";

import { eventOf, Followed, reserve } from "../src/changes.ts";
import type { Pending } from "../src/changes.ts";
import { checkMemberships, onMembership } from "../src/events.ts";
import type { MembershipEvent } from "../src/events.ts";
import { makeFollower } from "../src/follow.ts";
import { polling } from "../src/poll.ts";
import type { Membership } from "../src/shapes.ts";
import { identity, settled } from "./fixtures.ts";

const NOW = Date.parse("2026-12-11T12:00:00Z");

const membership = (
  id: string,
  fields: Partial<Membership> = {}
): Membership => ({
  campaign: {
    id: `c-${id}`,
    name: `Creator ${id}`,
    url: `https://www.patreon.com/${id}`,
  },
  currently_entitled_amount_cents: 500,
  id,
  patron_status: "active_patron",
  pledge_relationship_start: "2025-01-01T00:00:00Z",
  tiers: [{ id: "t1", title: "Supporter" }],
  will_pay_amount_cents: 500,
  ...fields,
});

/**
 * One look after `before`: the events it adds, and the record as it stands once every pending
 * event reached the engine (`delivered`), or with them still pending.
 */
const look = (
  before: Followed | undefined,
  now: readonly Membership[],
  delivered = true,
  options: {
    readonly epoch?: string;
    readonly skipped?: readonly string[];
  } = {}
) => {
  const { next } = reserve(before, now, {
    account: "personal",
    at: NOW,
    epoch: options.epoch ?? "e1",
    lapseDays: 3,
    skipped: options.skipped ?? [],
  });
  const added = next.pending.slice(before?.pending.length ?? 0);
  return { events: added, next: delivered ? { ...next, pending: [] } : next };
};

const changes = (events: readonly Pending[]) =>
  events.map(({ change, changed, membership_id }) =>
    changed === undefined
      ? `${membership_id}:${change}`
      : `${membership_id}:${change}:${changed.join("+")}`
  );

const changesOnly = (events: readonly Pending[]) =>
  events.filter(({ change }) => change === "changed");

/** Each look in turn, from a starting point; every id raised. */
const ids = (looks: readonly (readonly Membership[])[]) => {
  let record = look(undefined, looks[0] ?? []).next;
  const raised: string[] = [];
  for (const now of looks.slice(1)) {
    const { events, next } = look(record, now);
    raised.push(...events.map(({ event_id }) => event_id));
    record = next;
  }
  return raised;
};

await test("the first look records a starting point and raises nothing, lapses included", () => {
  const cancelled = membership("b", {
    next_charge_date: "2026-12-13T00:00:00Z",
    will_pay_amount_cents: 0,
  });
  const first = look(undefined, [membership("a"), cancelled]);
  assert.deepEqual(first.events, []);
  // The lapse open at the start is part of the starting point: the next look does not raise it.
  assert.deepEqual(look(first.next, [membership("a"), cancelled]).events, []);
});

await test("a new or rejoined membership started, a gone or former one ended, and tier, status or amount changed", () => {
  const first = look(undefined, [
    membership("a"),
    membership("b"),
    membership("c"),
    membership("d"),
    membership("f", { patron_status: "former_patron" }),
  ]);
  const { events } = look(first.next, [
    membership("a", {
      tiers: [{ id: "t2", title: "Patron" }],
      will_pay_amount_cents: 1000,
    }),
    membership("b", { patron_status: "former_patron" }),
    membership("d", { patron_status: "declined_patron" }),
    membership("e"),
    membership("f"),
  ]);
  // A declined payment also opens a lapse, with an id of its own.
  assert.deepEqual(changes(events), [
    "a:changed:tier+amount",
    "b:ended",
    "d:changed:status",
    "d:lapsing",
    "e:started",
    "f:started",
    "c:ended",
  ]);
});

await test("declined, fine, declined, fine, declined: every change has its own id", () => {
  const declined = membership("a", { patron_status: "declined_patron" });
  const fine = membership("a");
  // A decline also opens a lapse, with ids of its own; here, the changes.
  assert.deepEqual(
    ids([[fine], [declined], [fine], [declined], [fine], [declined]]).filter(
      (id) => id.includes(":changed:")
    ),
    [
      "patreon:personal:membership:a:changed:e1.1",
      "patreon:personal:membership:a:changed:e1.2",
      "patreon:personal:membership:a:changed:e1.3",
      "patreon:personal:membership:a:changed:e1.4",
      "patreon:personal:membership:a:changed:e1.5",
    ]
  );
});

await test("a change reserved and not yet raised keeps its id; the next change takes the next one", () => {
  // The decline is reserved and never cleared; the payment is fixed before the next look.
  const first = look(undefined, [membership("a")]).next;
  const declined = look(
    first,
    [membership("a", { patron_status: "declined_patron" })],
    false
  );
  const fixed = look(declined.next, [membership("a")], false);
  assert.deepEqual(
    fixed.next.pending
      .filter(({ change }) => change === "changed")
      .map(({ event_id }) => event_id),
    [
      "patreon:personal:membership:a:changed:e1.1",
      "patreon:personal:membership:a:changed:e1.2",
    ]
  );
});

await test("an end, a rejoin, and a new run of pledging between two looks are each their own event", () => {
  assert.deepEqual(ids([[membership("a")], [], [membership("a")]]), [
    "patreon:personal:membership:a:ended:e1.1",
    "patreon:personal:membership:a:started:e1.2",
  ]);
  assert.deepEqual(
    ids([
      [membership("a")],
      [membership("a", { pledge_relationship_start: "2026-12-01T00:00:00Z" })],
    ]),
    ["patreon:personal:membership:a:started:e1.1"]
  );
});

await test("a lapse is raised once while it lasts, and each new lapse has its own id", () => {
  const ok = membership("a");
  const lapsing = (date: string) =>
    membership("a", {
      next_charge_date: date,
      patron_status: "declined_patron",
    });
  const far = membership("b", {
    next_charge_date: "2027-01-11T00:00:00Z",
    will_pay_amount_cents: 0,
  });
  const raised = ids([
    [ok, far],
    [lapsing("2026-12-12T00:00:00Z"), far],
    [lapsing("2026-12-12T00:00:00Z"), far],
    [ok, far],
    [lapsing("2026-12-13T00:00:00Z"), far],
  ]).filter((id) => id.includes(":lapsing:"));
  assert.deepEqual(raised, [
    "patreon:personal:membership:a:lapsing:e1.1",
    "patreon:personal:membership:a:lapsing:e1.2",
  ]);
});

await test("tiers missing from one look are not a change, and the next look with tiers sees one", () => {
  const first = look(undefined, [membership("a")]).next;
  const without = look(first, [Struct.omit(membership("a"), ["tiers"])]);
  assert.deepEqual(without.events, []);
  const moved = look(without.next, [
    membership("a", { tiers: [{ id: "t2", title: "Patron" }] }),
  ]);
  assert.deepEqual(changes(moved.events), ["a:changed:tier"]);
});

await test("two copies, one without tiers: whichever reserves first, no change is under two ids", () => {
  const start = look(undefined, [membership("a")]).next;
  const withTiers = [
    membership("a", {
      patron_status: "declined_patron",
      tiers: [{ id: "t2", title: "Patron" }],
    }),
  ];
  const withoutTiers = withTiers.map((each) => Struct.omit(each, ["tiers"]));
  // The copy with tiers reserves first: the other finds the change reserved.
  const a = look(start, withTiers);
  assert.deepEqual(
    changes(changesOnly([...a.events, ...look(a.next, withoutTiers).events])),
    ["a:changed:status+tier"]
  );
  // The copy without tiers reserves first: the tier change is the next event, under the next id.
  const b = look(start, withoutTiers);
  const after = look(b.next, withTiers);
  assert.deepEqual(
    changesOnly([...b.events, ...after.events]).map(
      ({ changed, event_id }) => `${event_id}:${changed?.join("+")}`
    ),
    [
      "patreon:personal:membership:a:changed:e1.1:status",
      "patreon:personal:membership:a:changed:e1.2:tier",
    ]
  );
});

await test("the record keeps fingerprints and counters, never what Patreon said", () => {
  const first = look(undefined, [membership("a")]).next;
  const { next } = look(
    first,
    [
      membership("a", {
        campaign_lifetime_support_cents: 12_345,
        last_charge_status: "Declined",
        patron_status: "declined_patron",
        will_pay_amount_cents: 777,
      }),
    ],
    false
  );
  const kept = JSON.stringify(next);
  for (const word of [
    "Creator a",
    "Supporter",
    "declined_patron",
    "777",
    "12345",
    "Declined",
    "2025-01-01",
    "t1",
  ]) {
    assert.ok(!kept.includes(word), `the record holds ${word}`);
  }
});

await test("a record lost and started again never gives an id already used", () => {
  const declined = [membership("a", { patron_status: "declined_patron" })];
  const before = look(undefined, [membership("a")], true, { epoch: "e1" }).next;
  const lostRecord = look(undefined, [membership("a")], true, {
    epoch: "e2",
  }).next;
  const firstId = changesOnly(look(before, declined).events)[0]?.event_id;
  const againId = changesOnly(look(lostRecord, declined).events)[0]?.event_id;
  assert.equal(firstId, "patreon:personal:membership:a:changed:e1.1");
  assert.equal(againId, "patreon:personal:membership:a:changed:e2.1");
});

await test("a membership this look could not read is kept as recorded, not ended", () => {
  const before = look(undefined, [membership("a"), membership("c")]).next;
  const { events, next } = look(before, [membership("a")], true, {
    skipped: ["c"],
  });
  assert.deepEqual(events, []);
  assert.deepEqual(next.memberships.c, before.memberships.c);
});

await test("a membership skipped at the starting point raises nothing once it can be read", () => {
  const start = look(undefined, [membership("a")], true, {
    skipped: ["b"],
  }).next;
  assert.deepEqual(start.unread, ["b"]);
  const { events, next } = look(start, [membership("a"), membership("b")]);
  assert.deepEqual(events, []);
  assert.deepEqual(next.unread, []);
});

await test("after the starting point, a new membership first seen skipped starts once it can be read", () => {
  const start = look(undefined, [membership("a")]).next;
  const skippedLook = look(start, [membership("a")], true, { skipped: ["b"] });
  assert.deepEqual(skippedLook.events, []);
  assert.deepEqual(skippedLook.next.unread, []);
  const readable = look(skippedLook.next, [membership("a"), membership("b")]);
  assert.deepEqual(changes(readable.events), ["b:started"]);
});

await test("a membership unread at the starting point, gone and back, starts", () => {
  const start = look(undefined, [membership("a")], true, {
    skipped: ["b"],
  }).next;
  const gone = look(start, [membership("a")]).next;
  assert.deepEqual(gone.unread, []);
  const back = look(gone, [membership("a"), membership("b")]);
  assert.deepEqual(changes(back.events), ["b:started"]);
});

/** One copy of the worker, with connect answering `answers`, on a test worker over `state`. */
const following = (
  answers: (sent: Sent) => Answer,
  options: {
    readonly given?: Parameters<typeof settled>[0];
    readonly raised?: MembershipEvent[];
    readonly state?: MemoryState;
    /** Makes iii's state refuse to record, as an engine whose state worker is away. */
    readonly recordFails?: (payload: unknown) => boolean;
    /** While true, iii's state records a write that clears events, then loses its answer. */
    readonly clearingAnswerLost?: () => boolean;
    /** While true, a write waits for `release`, as a copy that read the record and stalled. */
    readonly writesStall?: () => boolean;
    /** While true, iii's state answers a write that takes claims back as a conflict, unwritten. */
    readonly settleConflicts?: () => boolean;
    /** While true, iii's state records a write that takes claims back, then loses its answer. */
    readonly settleAnswerLost?: () => boolean;
    /** While true, iii's state records every write, then loses its answer. */
    readonly writesAnswerLost?: () => boolean;
    readonly noAccount?: boolean;
    /** connect does not know the service at the first question, as at a fresh start. */
    readonly accountFailsOnce?: boolean;
    readonly poll?: boolean;
  } = {}
) => {
  const raised = options.raised ?? [];
  // How patreon::on-membership fails, as iii reports it; undefined while it answers.
  let raiseFails: string | undefined;
  // Resolved when a raise first hangs (raiseFailsWith("HANG")), as a look a stopped worker leaves,
  // or is held (raiseFailsWith("HOLD")) until `release`.
  const hung = Promise.withResolvers<undefined>();
  const released = Promise.withResolvers<boolean>();
  const requests: string[] = [];
  let askedForAccount = 0;
  const follower = serve(
    makeFollower(),
    implement(onMembership, (event) =>
      Effect.sync(() => {
        raised.push(event);
        return event;
      })
    )
  );
  const connect = serve(
    implement(connectRequest, (sent) => {
      requests.push(sent.path);
      const answer = answers(sent);
      return Effect.succeed({
        account: sent.account ?? "personal",
        body: answer.body,
        content_type: "application/json",
        headers: {},
        labels: [],
        status: answer.status,
      });
    }),
    implement(getAccount, (input) => {
      askedForAccount += 1;
      if (options.accountFailsOnce === true && askedForAccount === 1) {
        return Effect.fail(
          new UnknownService({ known: [], service: input.service })
        );
      }
      if (options.noAccount === true) {
        return Effect.fail(
          new AccountNotFound({
            available: [],
            service: input.service,
            sign_in_url: "http://127.0.0.1:3111/connect",
          })
        );
      }
      return Effect.succeed({
        account: input.account ?? "personal",
        connected_at: "2026-01-01T00:00:00.000Z",
        default: input.account === undefined,
        identity: { id: "u1", name: "A Patron" },
        labels: [],
        scopes: [],
        service: input.service,
        services: [input.service],
        sign_in_url: "http://127.0.0.1:3111/connect",
        status: "connected" as const,
      });
    })
  );
  type Failed = (
    code: string,
    message: string
  ) => Effect.Effect<never, CallFailed>;
  /** How iii's state answers a compare-and-set, as the options say. */
  const stateWrite = (
    sent: { readonly payload: unknown },
    proceed: Effect.Effect<unknown, CallFailed>,
    failed: Failed
  ): Effect.Effect<unknown, CallFailed> => {
    if (options.recordFails?.(sent.payload) === true) {
      return failed("TIMEOUT", "state is away");
    }
    if (options.writesStall?.() === true) {
      return Effect.andThen(
        Effect.sync(() => {
          hung.resolve(undefined);
        }),
        Effect.andThen(
          Effect.promise(async () => await released.promise),
          proceed
        )
      );
    }
    const lost = Effect.andThen(proceed, failed("TIMEOUT", "answer lost"));
    if (options.clearingAnswerLost?.() === true && clearing(sent.payload)) {
      return lost;
    }
    const written = attemptsWritten(sent);
    const takesBack = written.value < written.expected;
    if (options.settleConflicts?.() === true && takesBack) {
      return Effect.succeed({ swapped: false });
    }
    if (options.settleAnswerLost?.() === true && takesBack) {
      return lost;
    }
    return options.writesAnswerLost?.() === true ? lost : proceed;
  };
  /** How patreon::on-membership answers while it is made to fail with `code`. */
  const raiseOf = (
    code: string,
    proceed: Effect.Effect<unknown, CallFailed>,
    failed: Failed
  ): Effect.Effect<unknown, CallFailed> => {
    const reached = Effect.sync(() => {
      hung.resolve(undefined);
    });
    if (code === "HOLD") {
      // Held until released, then run with its answer lost: a raise that may have landed.
      return Effect.andThen(
        reached,
        Effect.andThen(
          Effect.promise(async () => await released.promise),
          Effect.andThen(proceed, failed("TIMEOUT", "no answer in time"))
        )
      );
    }
    if (code === "HOLD_REFUSED") {
      // Held until released, then refused by the engine: it never landed.
      return Effect.andThen(
        reached,
        Effect.andThen(
          Effect.promise(async () => await released.promise),
          failed("function_not_found", "refused by the engine")
        )
      );
    }
    if (code === "HANG") {
      // The raise reaches the engine and its answer never comes, as when the worker stops.
      return Effect.andThen(proceed, Effect.andThen(reached, Effect.never));
    }
    // A timeout runs the raise and loses its answer; a refusal never reaches it.
    return code === "TIMEOUT"
      ? Effect.andThen(proceed, failed("TIMEOUT", "no answer in time"))
      : failed(code, "refused by the engine");
  };
  const served = Layer.mergeAll(follower, connect);
  const worker = (
    options.poll === true ? Layer.mergeAll(served, polling) : served
  ).pipe(
    Layer.provide(settled(options.given)),
    Layer.provideMerge(
      testLayer({
        intercept: (sent, proceed) => {
          const failed = (code: string, message: string) =>
            Effect.fail(
              new CallFailed({ code, functionId: sent.functionId, message })
            );
          if (sent.functionId === "state::compare-and-set") {
            return stateWrite(sent, proceed, failed);
          }
          if (sent.functionId === onMembership.id && raiseFails !== undefined) {
            return raiseOf(raiseFails, proceed, failed);
          }
          return proceed;
        },
        name: "patreon",
        state: options.state ?? memoryState(),
      })
    )
  );
  /** One look. */
  const check = async () => {
    const result = await Effect.runPromise(
      Effect.result(call(checkMemberships, {})).pipe(Effect.provide(worker))
    );
    assert.ok(result._tag === "Success");
    return result.success;
  };
  /** Runs any effect on this copy's test worker. */
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(worker)));
  /** Runs the worker, poll included, for `hours` of test time. */
  const runFor = async (hours: number) => {
    await Effect.runPromise(
      TestClock.adjust(`${hours} hours`).pipe(
        Effect.provide(worker),
        Effect.provide(TestClock.layer())
      )
    );
  };
  return {
    check,
    raised,
    /** Settles once a raise hangs or is held. */
    hung: hung.promise,
    /** Lets a held raise go on. */
    release: () => {
      released.resolve(true);
    },
    /**
     * Makes every patreon::on-membership fail with `code`, or answer again with undefined; "HANG"
     * never answers, as a raise when the worker stops.
     */
    raiseFailsWith: (code: string | undefined) => {
      raiseFails = code;
    },
    requests,
    run,
    runFor,
  };
};

const changedFree = {
  "m-free": {
    currently_entitled_amount_cents: 300,
    patron_status: "active_patron",
    will_pay_amount_cents: 300,
  },
};

/** The compare-and-set that clears raised events: it leaves fewer pending than it expected. */
const pendingOf = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  "pending" in value &&
  Array.isArray(value.pending)
    ? value.pending.length
    : 0;
const fieldOf = (payload: unknown, name: string): unknown =>
  typeof payload === "object" && payload !== null
    ? Object.entries(payload).find(([key]) => key === name)?.[1]
    : undefined;
/** The attempts a compare-and-set writes and those it expects, summed over each due list. */
const attemptsWritten = (sent: { readonly payload: unknown }) => {
  const sum = (field: string) => {
    const record = Schema.decodeUnknownOption(Followed)(
      fieldOf(sent.payload, field)
    );
    return record._tag === "Some"
      ? record.value.pending.reduce(
          (all, { attempts }) => all + (attempts ?? 0),
          0
        )
      : 0;
  };
  return { expected: sum("expected"), value: sum("value") };
};
const clearing = (payload: unknown) =>
  pendingOf(fieldOf(payload, "value")) <
  pendingOf(fieldOf(payload, "expected"));

await test("the check raises each change as patreon::on-membership", async () => {
  let answer = identity();
  const { check, raised } = following(() => answer);
  assert.deepEqual(await check(), {
    code: "starting_point",
    first: true,
    memberships: 3,
    raised: 0,
  });
  answer = identity(true, changedFree);
  assert.deepEqual(await check(), { first: false, memberships: 3, raised: 1 });
  assert.deepEqual(
    raised.map(({ change, membership_id }) => `${membership_id}:${change}`),
    ["m-free:changed"]
  );
});

await test("a raised event identifies the membership and its change, and carries nothing it costs", async () => {
  let answer = identity();
  const { check, raised } = following(() => answer);
  await check();
  answer = identity(true, changedFree);
  await check();
  const [event] = raised;
  assert.ok(event !== undefined);
  assert.deepEqual(Object.keys(event).toSorted(), [
    "at",
    "change",
    "changed",
    "event_id",
    "membership_id",
    "patron_status",
  ]);
  // `changed` may name a facet ("amount") but carries no value; no key carries one either.
  const text = JSON.stringify(event);
  assert.doesNotMatch(
    text,
    /"[a-z_]*(?:amount|cents|lifetime|name|email|tier|campaign)[a-z_]*":/u
  );
});

await test("two copies of the worker on one state raise each change once", async () => {
  let answer = identity();
  const state = memoryState();
  const raised: MembershipEvent[] = [];
  const first = following(() => answer, { raised, state });
  const second = following(() => answer, { raised, state });
  const seeded = await first.check();
  assert.equal(seeded.first, true);
  const found = await second.check();
  assert.equal(found.first, false);
  answer = identity(true, changedFree);
  const bySecond = await second.check();
  assert.equal(bySecond.raised, 1);
  const byFirst = await first.check();
  assert.equal(byFirst.raised, 0);
  assert.equal(raised.length, 1);
});

await test("a change raised whose record was lost is raised again with the same event_id", async () => {
  let answer = identity();
  let lose = false;
  const { check, raised } = following(() => answer, {
    recordFails: (payload) => lose && clearing(payload),
  });
  await check();
  answer = identity(true, changedFree);
  lose = true;
  const lost = await check();
  assert.equal(lost.code, "record_failed");
  lose = false;
  const again = await check();
  assert.equal(again.code, undefined);
  assert.equal(raised.length, 2);
  assert.equal(new Set(raised.map(({ event_id }) => event_id)).size, 1);
  const after = await check();
  assert.equal(after.raised, 0);
});

await test("two copies, one without tiers, raise one change under one id", async () => {
  // The first copy's record of the raise is lost, so the second copy raises it again.
  let answer = identity();
  const state = memoryState();
  const raised: MembershipEvent[] = [];
  let lose = false;
  const withTiers = following(() => answer, {
    raised,
    recordFails: (payload) => lose && clearing(payload),
    state,
  });
  const withoutTiers = following(
    (sent) =>
      sent.query?.include?.includes("currently_entitled_tiers") === true
        ? { body: { errors: [{ title: "Gateway Timeout" }] }, status: 504 }
        : answer,
    { raised, state }
  );
  await withTiers.check();
  answer = identity(true, changedFree);
  lose = true;
  const lost = await withTiers.check();
  assert.equal(lost.code, "record_failed");
  lose = false;
  answer = identity(false, changedFree);
  const recorded = await withoutTiers.check();
  assert.equal(recorded.code, undefined);
  assert.equal(raised.length, 2);
  assert.equal(new Set(raised.map(({ event_id }) => event_id)).size, 1);
});

await test("an event whose record keeps failing is raised raise_attempts times, then given up once it can be recorded", async () => {
  let answer = identity();
  let lose = false;
  const { check, raised } = following(() => answer, {
    given: { raise_attempts: 2 },
    recordFails: (payload) => lose && clearing(payload),
  });
  await check();
  answer = identity(true, changedFree);
  lose = true;
  const looks = [await check(), await check(), await check()];
  // Taking it off the due list is a write too. That write failed and may have landed, so the id is
  // reported already; it did not land, so the next look gives it up again and reports it again.
  assert.deepEqual(
    looks.map(({ code, raised: count }) => `${code}:${count}`),
    ["record_failed:1", "record_failed:1", "record_failed:0"]
  );
  assert.equal(looks[2]?.given_up?.length, 1);
  lose = false;
  const dropped = await check();
  assert.equal(dropped.code, "gave_up");
  assert.deepEqual(dropped.given_up, looks[2]?.given_up);
  const after = await check();
  assert.equal(after.code, undefined);
  assert.equal(after.given_up, undefined);
  assert.equal(raised.length, 2);
});

/** A raise the engine refuses with `code`, more than raise_attempts times, then one it answers. */
const refusedThenAnswered = async (code: string) => {
  let answer = identity();
  const { check, raised, raiseFailsWith } = following(() => answer, {
    given: { raise_attempts: 2 },
  });
  await check();
  answer = identity(true, changedFree);
  raiseFailsWith(code);
  // A refused raise never landed, so it is not counted: it stays due past raise_attempts.
  const refused = [await check(), await check(), await check(), await check()];
  assert.deepEqual(
    refused.map(({ code: why, raised: count }) => `${why}:${count}`),
    ["raise_failed:0", "raise_failed:0", "raise_failed:0", "raise_failed:0"]
  );
  assert.equal(raised.length, 0);
  raiseFailsWith(undefined);
  const answered = await check();
  assert.equal(answered.code, undefined);
  assert.equal(answered.raised, 1);
  const after = await check();
  assert.equal(after.raised, 0);
  assert.equal(raised.length, 1);
};

await test("an event refused (function_not_found) more than raise_attempts times is raised once the engine answers", async () => {
  await refusedThenAnswered("function_not_found");
});

await test("an event refused (FORBIDDEN) more than raise_attempts times is raised once the engine answers", async () => {
  await refusedThenAnswered("FORBIDDEN");
});

await test("an event whose raise times out is raised raise_attempts times, then reported", async () => {
  let answer = identity();
  const { check, raised, raiseFailsWith } = following(() => answer, {
    given: { raise_attempts: 2 },
  });
  await check();
  answer = identity(true, changedFree);
  raiseFailsWith("TIMEOUT");
  const looks = [await check(), await check(), await check(), await check()];
  // Given up once, reported once: the look after has nothing due.
  assert.deepEqual(
    looks.map(({ code, raised: count }) => `${code}:${count}`),
    ["raise_failed:0", "raise_failed:0", "gave_up:0", "undefined:0"]
  );
  assert.equal(looks[2]?.given_up?.length, 1);
  assert.equal(looks[3]?.given_up, undefined);
  // Each timed-out raise ran, its answer lost: the subscriber saw it twice, under one id.
  assert.equal(raised.length, 2);
  assert.equal(new Set(raised.map(({ event_id }) => event_id)).size, 1);
});

/** The free membership paying `cents`: a change from what the last look saw. */
const paying = (cents: number) =>
  identity(true, {
    "m-free": {
      currently_entitled_amount_cents: cents,
      patron_status: "active_patron",
      will_pay_amount_cents: cents,
    },
  });

await test("a full due list holds the look, and once the engine answers the net change since arrives once", async () => {
  let answer = identity();
  const { check, raised, raiseFailsWith, run } = following(() => answer, {
    given: { max_due: 2 },
  });
  const stored = async () => {
    const read = await run(
      call(stateGet, { key: "followed/personal", scope: "patreon" })
    );
    assert.ok(read._tag === "Success");
    return Schema.decodeUnknownSync(Followed)(read.success);
  };
  await check();
  raiseFailsWith("function_not_found");
  answer = paying(300);
  const first = await check();
  answer = paying(400);
  const second = await check();
  const full = await stored();
  // Refused again, the list at max_due: the look records nothing new and leaves the record.
  answer = paying(500);
  const third = await check();
  answer = paying(600);
  const fourth = await check();
  assert.deepEqual(
    [first, second, third, fourth].map(
      ({ code, raised: count }) => `${code}:${count}`
    ),
    ["raise_failed:0", "raise_failed:0", "due_full:0", "due_full:0"]
  );
  assert.equal(full.pending.length, 2);
  assert.deepEqual(await stored(), full);
  assert.equal(raised.length, 0);
  // The engine answers: the due list drains, then the look carries on from where it stopped.
  raiseFailsWith(undefined);
  const draining = await check();
  assert.equal(draining.code, "due_full");
  assert.equal(draining.raised, 2);
  const after = await check();
  assert.equal(after.code, undefined);
  assert.equal(after.raised, 1);
  const quiet = await check();
  assert.equal(quiet.raised, 0);
  assert.equal(raised.length, 3);
  assert.equal(new Set(raised.map(({ event_id }) => event_id)).size, 3);
  assert.deepEqual(
    raised.map(({ change, membership_id }) => `${membership_id}:${change}`),
    ["m-free:changed", "m-free:changed", "m-free:changed"]
  );
  const drained = await stored();
  assert.equal(drained.pending.length, 0);
});

await test("one look's changes past max_due on an empty due list go ahead, so they never hold the account", async () => {
  let answer = identity();
  const { check, raised } = following(() => answer, {
    given: { max_due: 1 },
  });
  await check();
  answer = identity(true, {
    "m-active": { will_pay_amount_cents: 900 },
    "m-free": { patron_status: "active_patron", will_pay_amount_cents: 300 },
  });
  const both = await check();
  assert.equal(both.code, undefined);
  assert.equal(both.raised, 2);
  assert.equal(raised.length, 2);
});

await test("an event given up on leaves the due list for good, recorded as seen and reported once", async () => {
  let answer = identity();
  const state = memoryState();
  const raised: MembershipEvent[] = [];
  const given = { max_due: 1, raise_attempts: 1 };
  const copy = following(() => answer, { given, raised, state });
  const stored = async () => {
    const read = await copy.run(
      call(stateGet, { key: "followed/personal", scope: "patreon" })
    );
    assert.ok(read._tag === "Success");
    return Schema.decodeUnknownSync(Followed)(read.success);
  };
  await copy.check();
  copy.raiseFailsWith("TIMEOUT");
  answer = paying(300);
  const timedOut = await copy.check();
  assert.equal(timedOut.code, "raise_failed");
  const [timedOutEvent] = raised;
  // The engine answers again, and a newer change comes: the look gives the first event up, takes
  // it off the due list, and goes ahead with the newer one.
  copy.raiseFailsWith(undefined);
  answer = paying(400);
  const next = await copy.check();
  assert.equal(next.code, "gave_up");
  assert.deepEqual(next.given_up, [timedOutEvent?.event_id]);
  assert.equal(next.raised, 1);
  const record = await stored();
  assert.deepEqual(record.pending, []);
  // Seen: the same membership again raises nothing new.
  const quiet = await copy.check();
  assert.equal(quiet.code, undefined);
  assert.equal(quiet.given_up, undefined);
  assert.equal(quiet.raised, 0);
  // A restarted copy never brings it back.
  const restarted = following(() => answer, { given, raised, state });
  const fresh = await restarted.check();
  assert.equal(fresh.raised, 0);
  // The timed-out raise ran and lost its answer; the newer change arrived once.
  assert.equal(raised.length, 2);
  assert.equal(new Set(raised.map(({ event_id }) => event_id)).size, 2);
});

await test("an event given up by a write that landed with its answer lost is still reported", async () => {
  let answer = identity();
  let loseAnswer = false;
  const { check, raised, raiseFailsWith } = following(() => answer, {
    given: { raise_attempts: 1 },
    clearingAnswerLost: () => loseAnswer,
  });
  await check();
  raiseFailsWith("TIMEOUT");
  answer = paying(300);
  await check();
  raiseFailsWith(undefined);
  loseAnswer = true;
  const dropping = await check();
  assert.equal(dropping.code, "record_failed");
  assert.equal(dropping.given_up?.length, 1);
  loseAnswer = false;
  // The write had landed: the event is off the list, and nothing brings it back.
  const after = await check();
  assert.equal(after.code, undefined);
  assert.equal(after.given_up, undefined);
  assert.equal(after.raised, 0);
  assert.equal(raised.length, 1);
});

await test("attempts are counted per event across a restart and another copy, and given up once", async () => {
  let answer = identity();
  const state = memoryState();
  const raised: MembershipEvent[] = [];
  const given = { raise_attempts: 3 };
  const before = following(() => answer, { given, raised, state });
  await before.check();
  before.raiseFailsWith("TIMEOUT");
  answer = paying(300);
  const firstTwo = [await before.check(), await before.check()];
  assert.deepEqual(
    firstTwo.map(({ code }) => code),
    ["raise_failed", "raise_failed"]
  );
  // A restart: a new test layer on the same state goes on from the stored count.
  const restarted = following(() => answer, { given, raised, state });
  restarted.raiseFailsWith("TIMEOUT");
  const third = await restarted.check();
  assert.equal(third.code, "raise_failed");
  const givenUp = await restarted.check();
  assert.equal(givenUp.code, "gave_up");
  assert.equal(givenUp.given_up?.length, 1);
  // Another copy never brings it back, and nobody reports it again.
  const other = following(() => answer, { given, raised, state });
  const later = [await other.check(), await restarted.check()];
  for (const quiet of later) {
    assert.equal(quiet.given_up, undefined);
    assert.equal(quiet.raised, 0);
  }
  assert.equal(raised.length, 3);
  assert.equal(new Set(raised.map(({ event_id }) => event_id)).size, 1);
});

/** Both the paid and the free membership change: two events in one look. */
const twoChanges = () =>
  identity(true, {
    "m-active": { will_pay_amount_cents: 900 },
    "m-free": { patron_status: "active_patron", will_pay_amount_cents: 300 },
  });

await test("a look raises at most raises_per_look due events, oldest first, and leaves the rest due and unclaimed", async () => {
  let answer = identity();
  const { check, raised, run } = following(() => answer, {
    given: { raises_per_look: 1 },
  });
  await check();
  answer = twoChanges();
  const first = await check();
  assert.equal(first.code, "more_due");
  assert.equal(first.raised, 1);
  const read = await run(
    call(stateGet, { key: "followed/personal", scope: "patreon" })
  );
  assert.ok(read._tag === "Success");
  const left = Schema.decodeUnknownSync(Followed)(read.success).pending;
  assert.equal(left.length, 1);
  assert.equal(left[0]?.attempts, undefined);
  const second = await check();
  assert.equal(second.code, undefined);
  assert.equal(second.raised, 1);
  assert.equal(new Set(raised.map(({ event_id }) => event_id)).size, 2);
});

await test("a look stopped in its middle keeps what it recorded, and the next look carries on", async () => {
  let answer = identity();
  const state = memoryState();
  const raised: MembershipEvent[] = [];
  const given = { raise_attempts: 3, raises_per_look: 1 };
  const stopped = following(() => answer, { given, raised, state });
  await stopped.check();
  answer = twoChanges();
  stopped.raiseFailsWith("HANG");
  // The look reserves both events, claims the one it raises, and never ends.
  await Promise.race([stopped.check(), stopped.hung]);
  const read = await stopped.run(
    call(stateGet, { key: "followed/personal", scope: "patreon" })
  );
  assert.ok(read._tag === "Success");
  const recorded = Schema.decodeUnknownSync(Followed)(read.success).pending;
  assert.deepEqual(
    recorded.map(({ attempts }) => attempts),
    [1, undefined]
  );
  // Another copy, or this one restarted, goes on from the record: both events arrive.
  const next = following(() => answer, { given, raised, state });
  const looks = [await next.check(), await next.check(), await next.check()];
  assert.deepEqual(
    looks.map(({ code, raised: count }) => `${code}:${count}`),
    ["more_due:1", "undefined:1", "undefined:0"]
  );
  assert.equal(new Set(raised.map(({ event_id }) => event_id)).size, 2);
});

await test("two copies overlapping on one event's raise never pass raise_attempts together", async () => {
  let answer = identity();
  const state = memoryState();
  const raised: MembershipEvent[] = [];
  const given = { raise_attempts: 2 };
  const one = following(() => answer, { given, raised, state });
  const two = following(() => answer, { given, raised, state });
  await one.check();
  answer = paying(300);
  one.raiseFailsWith("HOLD");
  // The first copy claims an attempt and is in the middle of its raise.
  const firstLook = one.check();
  await one.hung;
  two.raiseFailsWith("TIMEOUT");
  const meanwhile = [await two.check(), await two.check()];
  assert.deepEqual(
    meanwhile.map(({ code }) => code),
    ["raise_failed", "gave_up"]
  );
  one.release();
  const ended = await firstLook;
  assert.equal(ended.code, "raise_failed");
  const after = await one.check();
  assert.equal(after.given_up, undefined);
  assert.equal(after.raised, 0);
  // Two raises in all, each claimed before it was made; given up once.
  assert.equal(raised.length, 2);
  assert.equal(
    [...meanwhile, ended, after].flatMap(({ given_up }) => given_up ?? [])
      .length,
    1
  );
});

await test("a copy that read before an event was given up cannot write it back", async () => {
  let answer = identity();
  const state = memoryState();
  const raised: MembershipEvent[] = [];
  const given = { raise_attempts: 1 };
  const other = following(() => answer, { given, raised, state });
  await other.check();
  // The stalled copy sees the change and reads the record before anyone reserves it.
  const stalledAnswer = paying(300);
  const stalled = following(() => stalledAnswer, {
    given,
    raised,
    state,
    writesStall: () => true,
  });
  const stalledLook = stalled.check();
  await stalled.hung;
  // Meanwhile the other copy reserves that change, gives it up, sees the membership change back,
  // and gives that up too: the record's fingerprints are back where the stalled copy read them.
  other.raiseFailsWith("TIMEOUT");
  answer = paying(300);
  await other.check();
  const first = await other.check();
  assert.equal(first.given_up?.length, 1);
  answer = identity();
  await other.check();
  const second = await other.check();
  assert.equal(second.given_up?.length, 1);
  const read = await other.run(
    call(stateGet, { key: "followed/personal", scope: "patreon" })
  );
  assert.ok(read._tag === "Success");
  assert.deepEqual(
    Schema.decodeUnknownSync(Followed)(read.success).pending,
    []
  );
  const raisedBefore = raised.length;
  // The stalled write expected the record before the change: it conflicts and raises nothing.
  stalled.release();
  const ended = await stalledLook;
  assert.equal(ended.code, "record_conflict");
  assert.equal(raised.length, raisedBefore);
});

await test("a give-back that meets another copy's claim is not written, so that claim still counts", async () => {
  let answer = identity();
  const state = memoryState();
  const raised: MembershipEvent[] = [];
  const given = { raise_attempts: 5 };
  const one = following(() => answer, { given, raised, state });
  const two = following(() => answer, { given, raised, state });
  await one.check();
  answer = paying(300);
  // The first copy claims and is held; the second claims and its raise times out.
  one.raiseFailsWith("HOLD_REFUSED");
  const held = one.check();
  await one.hung;
  two.raiseFailsWith("TIMEOUT");
  const meanwhile = await two.check();
  assert.equal(meanwhile.code, "raise_failed");
  // The first raise is refused; its give-back expects the record it wrote, and finds another.
  one.release();
  const refused = await held;
  assert.equal(refused.code, "record_conflict");
  const read = await one.run(
    call(stateGet, { key: "followed/personal", scope: "patreon" })
  );
  assert.ok(read._tag === "Success");
  assert.deepEqual(
    Schema.decodeUnknownSync(Followed)(read.success).pending.map(
      ({ attempts }) => attempts
    ),
    [2]
  );
});

await test("a status Patreon does not document reaches the event as null, and the look says so", async () => {
  let answer = identity();
  const { check, raised } = following(() => answer);
  await check();
  answer = identity(true, { "m-free": { patron_status: "paused_patron" } });
  const unknown = await check();
  assert.equal(unknown.code, "unknown_status");
  assert.equal(raised.length, 1);
  assert.equal(raised[0]?.patron_status, null);
});

await test("a refused raise whose give-back cannot be written leaves the count high, never low", async () => {
  let answer = identity();
  let conflicting = true;
  const { check, raiseFailsWith, run } = following(() => answer, {
    given: { raise_attempts: 5 },
    settleConflicts: () => conflicting,
  });
  await check();
  answer = paying(300);
  raiseFailsWith("function_not_found");
  // Each look claims a try and is refused; the write that would give it back conflicts.
  const refused = [await check(), await check(), await check()];
  assert.deepEqual(
    refused.map(({ code, given_up }) => `${code}:${given_up?.length ?? 0}`),
    ["record_conflict:0", "record_conflict:0", "record_conflict:0"]
  );
  conflicting = false;
  const settledLook = await check();
  assert.equal(settledLook.code, "raise_failed");
  const read = await run(
    call(stateGet, { key: "followed/personal", scope: "patreon" })
  );
  assert.ok(read._tag === "Success");
  // Three claims stayed counted; the fourth was given back.
  assert.deepEqual(
    Schema.decodeUnknownSync(Followed)(read.success).pending.map(
      ({ attempts }) => attempts
    ),
    [3]
  );
});

await test("a claim whose write fails unwritten costs nothing, and another copy goes on from the stored count", async () => {
  let answer = identity();
  let failing = false;
  const state = memoryState();
  const raised: MembershipEvent[] = [];
  const given = { raise_attempts: 2 };
  const one = following(() => answer, {
    given,
    raised,
    // The write that claims fails unwritten: it writes more attempts than it expects.
    recordFails: (payload) =>
      failing &&
      attemptsWritten({ payload }).value >
        attemptsWritten({ payload }).expected,
    state,
  });
  const two = following(() => answer, { given, raised, state });
  await one.check();
  answer = paying(300);
  // Reserved, its refused claim taken back: due, with nothing counted.
  two.raiseFailsWith("function_not_found");
  await two.check();
  // The first copy's claim is not written, so it counts nothing.
  failing = true;
  const notWritten = await one.check();
  assert.equal(notWritten.code, "record_failed");
  failing = false;
  // The second copy claims and raises; the first copy goes on from the stored count.
  two.raiseFailsWith("TIMEOUT");
  one.raiseFailsWith("TIMEOUT");
  const looks = [await two.check(), await one.check(), await two.check()];
  assert.deepEqual(
    looks.map(({ code }) => code),
    ["raise_failed", "raise_failed", "gave_up"]
  );
  assert.equal(raised.length, 2);
});

await test("a refused raise whose give-back landed with its answer lost leaves the count where it was", async () => {
  let answer = identity();
  let losing = false;
  const state = memoryState();
  const raised: MembershipEvent[] = [];
  const given = { raise_attempts: 2 };
  const one = following(() => answer, {
    given,
    raised,
    settleAnswerLost: () => losing,
    state,
  });
  const two = following(() => answer, { given, raised, state });
  await one.check();
  answer = paying(300);
  // Refused; the write that gives the claim back lands and loses its answer.
  one.raiseFailsWith("function_not_found");
  losing = true;
  const lost = await one.check();
  assert.equal(lost.code, "record_failed");
  losing = false;
  // The second copy claims and raises; the first copy goes on from the stored count.
  two.raiseFailsWith("TIMEOUT");
  one.raiseFailsWith("TIMEOUT");
  const looks = [await two.check(), await one.check(), await two.check()];
  assert.deepEqual(
    looks.map(({ code }) => code),
    ["raise_failed", "raise_failed", "gave_up"]
  );
  assert.equal(raised.length, 2);
});

await test("looks stopped at their first raise count only the raise in flight, and give up no event they never raised", async () => {
  let answer = identity();
  const state = memoryState();
  const raised: MembershipEvent[] = [];
  const given = { raise_attempts: 3 };
  await following(() => answer, { given, raised, state }).check();
  answer = twoChanges();
  // Three looks, each stopped in its first raise, as by a worker that stops.
  const stopAtFirstRaise = async () => {
    const stopped = following(() => answer, { given, raised, state });
    stopped.raiseFailsWith("HANG");
    await Promise.race([stopped.check(), stopped.hung]);
  };
  await stopAtFirstRaise();
  await stopAtFirstRaise();
  await stopAtFirstRaise();
  const read = await following(() => answer, { given, raised, state }).run(
    call(stateGet, { key: "followed/personal", scope: "patreon" })
  );
  assert.ok(read._tag === "Success");
  assert.deepEqual(
    Schema.decodeUnknownSync(Followed)(read.success).pending.map(
      ({ attempts }) => attempts ?? 0
    ),
    [3, 0]
  );
  const next = await following(() => answer, { given, raised, state }).check();
  assert.equal(next.given_up?.length, 1);
  assert.equal(next.raised, 1);
  // Every event given up was raised at least once first.
  const raisedIds = new Set(raised.map(({ event_id }) => event_id));
  for (const id of next.given_up ?? []) {
    assert.ok(raisedIds.has(id), `${id} given up without a raise`);
  }
});

await test("a claim that lands with its answer lost costs one try of that one event alone", async () => {
  let answer = identity();
  let losing = false;
  const { check, run } = following(() => answer, {
    given: { raise_attempts: 3 },
    writesAnswerLost: () => losing,
  });
  await check();
  answer = twoChanges();
  losing = true;
  const lost = [await check(), await check(), await check()];
  assert.deepEqual(
    lost.map(({ code }) => code),
    ["record_failed", "record_failed", "record_failed"]
  );
  losing = false;
  const read = await run(
    call(stateGet, { key: "followed/personal", scope: "patreon" })
  );
  assert.ok(read._tag === "Success");
  assert.deepEqual(
    Schema.decodeUnknownSync(Followed)(read.success).pending.map(
      ({ attempts }) => attempts ?? 0
    ),
    [3, 0]
  );
  const next = await check();
  assert.equal(next.given_up?.length, 1);
  assert.equal(next.raised, 1);
});

await test("an event carries no attempt count", () => {
  const event = eventOf(
    {
      at: "2026-12-11T12:00:00.000Z",
      attempts: 2,
      change: "changed",
      event_id: "patreon:personal:membership:m:changed:e.1",
      membership_id: "m",
    },
    []
  );
  assert.equal(Object.hasOwn(event, "attempts"), false);
});

await test("an answer without the memberships relationship is read as unread, never as none", async () => {
  let answer: Answer = identity();
  const { check, raised } = following(() => answer);
  await check();
  const full = identity();
  answer = {
    ...full,
    body: {
      ...full.body,
      data: { ...full.body.data, relationships: {} },
      included: [],
    },
  };
  const blind = await check();
  assert.equal(blind.code, "read_failed");
  // A relationship without a list of data (links only, or null) is unread too.
  answer = {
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
  const nulled = await check();
  assert.equal(nulled.code, "read_failed");
  answer = identity();
  const back = await check();
  assert.equal(back.code, undefined);
  assert.equal(raised.length, 0);
});

await test("a record cleared after it could not be read starts again, and the look says so", async () => {
  const { check, raised, run } = following(() => identity());
  await run(
    call(stateSet, {
      key: "followed/personal",
      scope: "patreon",
      value: { version: 1 },
    })
  );
  const unreadable = await check();
  assert.equal(unreadable.code, "record_unreadable");
  await run(call(stateTake, { key: "followed/personal", scope: "patreon" }));
  const fresh = await check();
  assert.equal(fresh.first, true);
  assert.equal(fresh.code, "starting_point");
  const after = await check();
  assert.equal(after.code, undefined);
  assert.equal(raised.length, 0);
});

await test("without a connected account the poll does not look", async () => {
  const { requests, runFor } = following(() => identity(), {
    given: { poll_minutes: 60 },
    noAccount: true,
    poll: true,
  });
  await runFor(3);
  assert.deepEqual(requests, []);
});

await test("with an account the poll looks every poll_minutes", async () => {
  const { requests, runFor } = following(() => identity(), {
    given: { poll_minutes: 60 },
    poll: true,
  });
  await runFor(2);
  // At the start, after one hour and after two: three looks, one request each.
  assert.equal(requests.length, 3);
});

await test("a record this worker did not write is left as it is, and the look says so", async () => {
  const { check, raised, run } = following(() => identity(true, changedFree));
  const junk = { written: "by something else" };
  await run(
    call(stateSet, { key: "followed/personal", scope: "patreon", value: junk })
  );
  const looked = await check();
  assert.equal(looked.code, "record_unreadable");
  assert.equal(raised.length, 0);
  const kept = await run(
    call(stateGet, { key: "followed/personal", scope: "patreon" })
  );
  assert.ok(kept._tag === "Success");
  assert.deepEqual(kept.success, junk);
});

await test("a membership listed without its campaign is kept as recorded, and the look says so", async () => {
  let answer: Answer = identity();
  const { check, raised } = following(() => answer);
  await check();
  // Patreon gives an active membership's campaign without an address: the reading leaves it out.
  const full = identity();
  answer = {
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
  const looked = await check();
  assert.equal(looked.code, "skipped");
  assert.equal(looked.skipped, 1);
  // Readable again: nothing ended in between, so nothing started.
  answer = identity();
  const back = await check();
  assert.equal(back.code, undefined);
  assert.equal(raised.length, 0);
});

await test("a membership the identity names but leaves out is skipped, not ended", async () => {
  let answer: Answer = identity();
  const { check, raised } = following(() => answer);
  await check();
  const full = identity();
  answer = {
    ...full,
    body: {
      ...full.body,
      included: full.body.included.filter(
        (each) => !(each.id === "m-active" && each.type === "member")
      ),
    },
  };
  const looked = await check();
  assert.equal(looked.code, "skipped");
  answer = identity();
  await check();
  assert.equal(raised.length, 0);
});

await test("the poll survives connect not knowing the service yet, and looks later", async () => {
  const { requests, runFor } = following(() => identity(), {
    accountFailsOnce: true,
    given: { poll_minutes: 60 },
    poll: true,
  });
  await runFor(3);
  assert.ok(requests.length >= 1, `looked ${requests.length} times`);
});
