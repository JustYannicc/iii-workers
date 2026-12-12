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
import { Effect, Layer, Struct } from "effect";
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
import { stateGet, stateSet } from "iii-effect/state";

import { reserve } from "../src/changes.ts";
import type { Followed, Pending } from "../src/changes.ts";
import { checkMemberships, onMembership } from "../src/events.ts";
import type { MembershipEvent } from "../src/events.ts";
import { makeFollower, polling } from "../src/follow.ts";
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
    readonly noAccount?: boolean;
    /** connect does not know the service at the first question, as at a fresh start. */
    readonly accountFailsOnce?: boolean;
    readonly poll?: boolean;
  } = {}
) => {
  const raised = options.raised ?? [];
  let reach = true;
  const requests: string[] = [];
  let askedForAccount = 0;
  const follower = serve(
    makeFollower(),
    implement(onMembership, (event) =>
      reach
        ? Effect.sync(() => {
            raised.push(event);
            return event;
          })
        : Effect.die("the engine is away")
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
  const served = Layer.mergeAll(follower, connect);
  const worker = (
    options.poll === true ? Layer.mergeAll(served, polling) : served
  ).pipe(
    Layer.provide(settled(options.given)),
    Layer.provideMerge(
      testLayer({
        intercept: (sent, proceed) =>
          sent.functionId === "state::compare-and-set" &&
          options.recordFails?.(sent.payload) === true
            ? Effect.fail(
                new CallFailed({
                  code: "TIMEOUT",
                  functionId: sent.functionId,
                  message: "state is away",
                })
              )
            : proceed,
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
        Effect.provide(worker.pipe(Layer.provideMerge(TestClock.layer())))
      )
    );
  };
  return {
    check,
    raised,
    reachable: (value: boolean) => {
      reach = value;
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
const clearing = (payload: unknown) =>
  pendingOf(fieldOf(payload, "value")) <
  pendingOf(fieldOf(payload, "expected"));

await test("the check raises each change as patreon::on-membership", async () => {
  let answer = identity();
  const { check, raised } = following(() => answer);
  assert.deepEqual(await check(), { first: true, memberships: 3, raised: 0 });
  answer = identity(true, changedFree);
  assert.deepEqual(await check(), { first: false, memberships: 3, raised: 1 });
  assert.deepEqual(
    raised.map(({ change, membership_id }) => `${membership_id}:${change}`),
    ["m-free:changed"]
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

await test("an event whose record keeps failing is raised raise_attempts times, then reported", async () => {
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
  assert.deepEqual(
    looks.map(({ code, raised: count }) => `${code}:${count}`),
    ["record_failed:1", "record_failed:1", "gave_up:0"]
  );
  assert.equal(looks[2]?.given_up?.length, 1);
  assert.equal(raised.length, 2);
});

await test("an event that does not reach the engine is retried, then left pending and reported", async () => {
  let answer = identity();
  const { check, raised, reachable } = following(() => answer, {
    given: { raise_attempts: 2 },
  });
  await check();
  answer = identity(true, changedFree);
  reachable(false);
  const failed = [await check(), await check()];
  assert.deepEqual(
    failed.map(({ code }) => code),
    ["raise_failed", "raise_failed"]
  );
  reachable(true);
  // Given up on in this copy: not raised, still not recorded as raised, and reported each look.
  const gaveUp = [await check(), await check()];
  assert.deepEqual(
    gaveUp.map(({ code, raised: count }) => `${code}:${count}`),
    ["gave_up:0", "gave_up:0"]
  );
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
