// What finished answers still take from an account's limit. This release keeps a running total for
// each of several finishes, the previous one a single sum. A release that counts less than what no
// reading covers yet would overspend the account, and nothing would fail.
import assert from "node:assert/strict";

import { Effect } from "effect";
import type { SqlClient } from "effect/sql";

import { checkForRestore, installed, takeOver } from "./pool.ts";
import { current } from "./release.ts";
import type { Release } from "./release.ts";
import { ask, openWriter } from "./writer.ts";
import type { Writer } from "./writer.ts";

const account = "free";
// `route` in writer.ts: the provider always reports this much, whatever was sent.
const reported = 70;
const second = 1000;

export const overlapAcross = async (writes: Release, reads: Release) => {
  const db = await installed();
  let readAt = db.now();
  const generation = async (
    release: Release,
    use: (writer: Writer) => Effect.Effect<void, unknown, SqlClient.SqlClient>
  ) => {
    await takeOver(db, release);
    const writer = await db.as(
      "pool_writer",
      openWriter(release, [account], { readAt: () => readAt }).pipe(
        Effect.tap(use)
      )
    );
    await db.as("pool_writer", writer.close);
  };
  const admit = ({ routing }: Writer, requests: number) =>
    routing.admit(
      { ...ask(db.now(), account), estimate: { requests } },
      () => Effect.void
    );
  /** The largest request the account still takes on the reading of `at`. */
  const room = (writer: Writer, at: number) =>
    Effect.gen(function* tryEach() {
      const before = readAt;
      readAt = at;
      let most = 0;
      for (let requests = 10; requests <= 100; requests += 10) {
        const fits = yield* admit(writer, requests).pipe(
          Effect.flatMap((ticket) =>
            writer.routing.finish(ticket, { kind: "never_dispatched" })
          ),
          Effect.as(true),
          Effect.catchTag("RoutingError", () => Effect.succeed(false))
        );
        most = fits ? requests : most;
      }
      readAt = before;
      return most;
    });
  /** Answers of 10 that run at the same time and end a second apart. */
  const answers = (writer: Writer, count: number) =>
    Effect.gen(function* overlap() {
      const tickets = [];
      for (let turn = 0; turn < count; turn += 1) {
        tickets.push(yield* admit(writer, 10));
      }
      for (const ticket of tickets) {
        yield* db.pass(db.now() + second);
        yield* writer.routing.finish(ticket, { kind: "completed" });
      }
    });

  const first = db.now() + 1;
  await generation(writes, (writer) =>
    Effect.gen(function* fill() {
      yield* db.pass(first);
      readAt = first;
      yield* answers(writer, 6);
      assert.equal(yield* room(writer, first), reported - 60);
      const halfway = yield* room(writer, first + 3 * second + 1);
      assert.equal(halfway, writes === current ? reported - 30 : reported - 60);
    })
  );
  let later = 0;
  await generation(reads, (writer) =>
    Effect.gen(function* goOn() {
      // Whichever release takes over has only the whole amount left, until a reading covers it.
      assert.equal(yield* room(writer, first), reported - 60);
      assert.equal(yield* room(writer, first + 3 * second + 1), reported - 60);
      later = db.now();
      assert.equal(yield* room(writer, later), reported);
      readAt = later;
      yield* answers(writer, 3);
      assert.equal(yield* room(writer, later), reported - 30);
    })
  );
  await generation(writes, (writer) =>
    Effect.gen(function* takeBack() {
      assert.equal(yield* room(writer, later), reported - 30);
      assert.equal(yield* room(writer, db.now()), reported);
    })
  );
  await takeOver(db, reads);
  await checkForRestore(db, reads);
};
