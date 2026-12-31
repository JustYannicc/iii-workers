// A request that is still running when another release takes over. Which limits it booked can
// differ between releases: one that knows the rule leaves out another model family's week. The new
// owner has to settle what the hold names, and the account has to serve again.
import assert from "node:assert/strict";

import { Effect } from "effect";

import { checkForRestore, installed, takeOver } from "./pool.ts";
import type { Release } from "./release.ts";
import { ask, claude, openWriter } from "./writer.ts";
import type { Writer } from "./writer.ts";

const estimate = 100;
/** The limits a request for Opus books: a seat has no week for all models. */
const own = {
  claude: ["claude-five_hour", "claude-seven_day"],
  seat: ["seat-five_hour"],
};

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

export const runningAcross = async (
  account: keyof typeof own,
  writes: Release,
  reads: Release
) => {
  const db = await installed();
  let readAt = db.now();
  const open = async (release: Release) => {
    await takeOver(db, release);
    return await db.as(
      "pool_writer",
      openWriter(release, [account], { readAt: () => readAt })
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
      for (const bucket of own[account]) {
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
      for (const bucket of own[account]) {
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
