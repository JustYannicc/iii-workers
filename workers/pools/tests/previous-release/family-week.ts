// A request that is still running when another release takes over. Which limits it booked can
// differ between releases: one that knows the rule leaves out another model family's week. The new
// owner has to settle what the hold names, and the account has to serve again.
import assert from "node:assert/strict";

import { Effect } from "effect";
import type { SqlClient } from "effect/sql";

import { checkForRestore, installed, takeOver } from "./pool.ts";
import { current } from "./release.ts";
import type { Release } from "./release.ts";
import { ask, claude, openWriter, seat } from "./writer.ts";
import type { Writer } from "./writer.ts";

const estimate = 100;
const own = ["claude-five_hour", "claude-seven_day"];

/** What is charged on each limit, and how much of that by requests still running. */
const charges = (writer: Writer) =>
  writer.routing.snapshot.pipe(
    Effect.map((view) => {
      const total: Record<string, number> = {};
      let running = 0;
      for (const { bucket, amount, settledAt } of view.charges) {
        total[bucket] = (total[bucket] ?? 0) + amount;
        running += settledAt === null ? 1 : 0;
      }
      return { total, running, streams: view.streams.map((s) => s.count) };
    })
  );

export const runningAcross = async (writes: Release, reads: Release) => {
  const db = await installed();
  let readAt = db.now();
  const open = async (release: Release) => {
    await takeOver(db, release);
    return await db.as(
      "pool_writer",
      openWriter(release, [claude.account], { readAt: () => readAt })
    );
  };
  const admit = ({ routing }: Writer) =>
    routing.admit(
      {
        ...ask(db.now(), claude.model),
        provider: "claude",
        estimate: { basis_points: estimate },
      },
      () => Effect.void
    );

  const first = await open(writes);
  const booked = await db.as(
    "pool_writer",
    Effect.gen(function* leaveRunning() {
      // Still fresh enough after the next takeover.
      readAt = db.now();
      yield* admit(first);
      const { total, running, streams } = yield* charges(first);
      assert.deepEqual(streams, [1]);
      assert.equal(running, Object.keys(total).length);
      for (const bucket of own) {
        assert.equal(total[bucket], estimate);
      }
      yield* first.close;
      return total;
    })
  );
  const second = await open(reads);
  await db.as(
    "pool_writer",
    Effect.gen(function* goOn() {
      // The lost request costs what it booked, once, and holds no place.
      assert.deepEqual(yield* charges(second), {
        total: booked,
        running: 0,
        streams: [],
      });
      // The account serves before a newer reading covers that, and after it.
      const serve = admit(second).pipe(
        Effect.flatMap((ticket) =>
          second.routing.finish(ticket, { kind: "completed" })
        )
      );
      yield* serve;
      const { total, running } = yield* charges(second);
      assert.equal(running, 0);
      for (const bucket of own) {
        assert.equal(total[bucket], 2 * estimate);
      }
      yield* db.pass(db.now() + 1000);
      readAt = db.now();
      yield* serve;
      yield* second.close;
    })
  );
  await takeOver(db, writes);
  await checkForRestore(db, writes);
};

// The previous release does not know a seat without a common week and sends it nothing. What this
// release left running on one has to be settled all the same, and the seat serves again here.
export const seatRunningBetween = async (previous: Release) => {
  const db = await installed();
  const booked = {
    [`${seat.account}-five_hour`]: estimate,
  };
  const admit = ({ routing }: Writer, model: string) =>
    routing.admit(
      {
        ...ask(db.now(), model),
        provider: "claude",
        estimate: { basis_points: estimate },
      },
      () => Effect.void
    );
  const generation = async (
    release: Release,
    accounts: readonly string[],
    use: (writer: Writer) => Effect.Effect<void, unknown, SqlClient.SqlClient>
  ) => {
    await takeOver(db, release);
    await db.as(
      "pool_writer",
      openWriter(release, accounts).pipe(
        Effect.tap(use),
        Effect.flatMap(({ close }) => close)
      )
    );
  };
  await generation(current, [seat.account], (writer) =>
    Effect.gen(function* leaveRunning() {
      assert.equal((yield* admit(writer, seat.model)).account, seat.account);
      assert.deepEqual(yield* charges(writer), {
        total: booked,
        running: 1,
        streams: [1],
      });
    })
  );
  await generation(previous, [seat.account, claude.account], (writer) =>
    Effect.gen(function* goOn() {
      assert.deepEqual(yield* charges(writer), {
        total: booked,
        running: 0,
        streams: [],
      });
      const ticket = yield* admit(writer, claude.model);
      assert.equal(ticket.account, claude.account);
      yield* writer.routing.finish(ticket, { kind: "never_dispatched" });
    })
  );
  await checkForRestore(db, previous);
  await generation(current, [seat.account], (writer) =>
    Effect.gen(function* serveAgain() {
      const ticket = yield* admit(writer, seat.model);
      assert.equal(ticket.account, seat.account);
      yield* writer.routing.finish(ticket, { kind: "completed" });
    })
  );
};
