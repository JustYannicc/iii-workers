// A real PostgreSQL restarts at each point of a booking. The writer goes on and
// books every answer once. Runs where live-database-restart.ts finds a server.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect } from "effect";
import type { Scope } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";

import {
  plenty,
  pool,
  site,
  tokens,
  waitInCommit,
} from "./live-booking-fixture.ts";
import type { Strike } from "./live-booking-fixture.ts";
import { disposableServer } from "./live-database-restart.ts";
import type { Server } from "./live-database-restart.ts";

type Site = Effect.Success<ReturnType<typeof site>>;
const throttle = () =>
  new Response(null, { status: 429, headers: { "retry-after": "1" } });
const unavailable = { status: 503, code: "unavailable" };

const everyPoint = ({ next, open }: Site) =>
  Effect.gen(function* strikeEachPoint() {
    const now = yield* open;
    const { sql } = now;
    yield* waitInCommit;
    const survives = (name: string, strike: Strike, throttled = false) =>
      Effect.gen(function* survive() {
        const before = yield* now.booked;
        const sent = now.sent.length;
        const begun = now.begun.length;
        if (throttled) {
          now.refusals.push(throttle);
        }
        next.strike = strike;
        const { reply, ms } = yield* now.ask();
        assert.deepEqual([reply, now.faults], [undefined, []], name);
        assert.equal(next.strike, undefined, `${name}: it happened`);
        assert.equal(now.sent.length, sent + 1, `${name}: sent once`);
        const expected = { open: 0, tokens: before.tokens + tokens };
        assert.deepEqual(yield* now.booked, expected, name);
        assert.deepEqual(
          yield* sql`SELECT turn->>'status' AS status, ready FROM gateway_outbox
            WHERE delivery IN ${sql.in(now.begun.slice(begun))} ORDER BY status`,
          [
            { status: "ok", ready: true },
            ...(throttled ? [{ status: "throttled", ready: true }] : []),
          ],
          name
        );
        console.log(`PASS ${name}: ${ms} ms`);
      });
    yield* survives("away before the booking", {
      at: "answer",
      point: "inside",
    });
    for (const point of ["inside", "unsaved", "saved"] as const) {
      yield* survives(`booking, ${point}`, { at: "terminal", point });
      yield* survives(`admission, ${point}`, { at: "begin", point });
      const second = `second choice, ${point}`;
      yield* survives(
        `settled for a ${second}`,
        { at: "reselecting", point },
        true
      );
      yield* survives(
        `admitted as a ${second}`,
        { at: "retried", point },
        true
      );
    }
    yield* survives("away for four seconds", {
      at: "terminal",
      point: "saved",
      meanwhile: Effect.sleep("4 seconds"),
    });

    // No other account is left, so the first refusal is noted for good.
    const { booked, sent } = now;
    const before = yield* booked;
    const count = sent.length;
    const first = now.begun.length;
    now.refusals.push(() => {
      next.remaining = 0;
      return throttle();
    });
    next.strike = { at: "note", point: "inside" };
    const noted = yield* now.ask();
    next.remaining = plenty;
    assert.deepEqual([noted.reply?.status, now.faults], [429, []]);
    assert.equal(next.strike, undefined);
    assert.deepEqual([sent.length, yield* booked], [count, before]);
    assert.deepEqual(
      yield* sql`SELECT turn->>'status' AS status, ready FROM gateway_outbox
        WHERE delivery IN ${sql.in(now.begun.slice(first))}`,
      [{ status: "throttled", ready: true }]
    );
    console.log("PASS the note after a failed second choice is written once");

    // The first choice was rolled back, and now every account has to rest.
    const resting = ["one", "two", "three", "four"].map((account) => ({
      account,
      provider: "lab",
      retryAt: Date.now() + 60_000,
    }));
    next.strike = {
      at: "begin",
      point: "inside",
      meanwhile: Effect.gen(function* restAll() {
        const other = yield* SqlClient.SqlClient;
        yield* other`UPDATE gateway_route_state SET body =
          jsonb_set(body::jsonb, '{cooldowns}', ${JSON.stringify(resting)}::jsonb)::text`;
      }),
    };
    const refused = yield* now.ask();
    assert.deepEqual([refused.reply?.status, now.faults], [429, []]);
    assert.deepEqual([sent.length, yield* booked], [count, before]);
    console.log("PASS a refusal after a proven rollback stops nothing");

    const denials = sql`SELECT count(*)::int AS n FROM gateway_outbox
      WHERE turn->>'status'='denied' AND ready`;
    yield* now.outbox.writeRefusals;
    const [earlier] = yield* denials;
    next.remaining = 0;
    const { reply } = yield* now.ask();
    next.remaining = plenty;
    assert.deepEqual([reply?.status, now.faults], [429, []]);
    // It costs no transaction until the next pass writes it.
    assert.deepEqual((yield* denials)[0], earlier);
    assert.equal(yield* now.outbox.writeRefusals, 1);
    assert.equal(yield* now.outbox.writeRefusals, 0);
    assert.equal((yield* denials)[0]?.n, Number(earlier?.n) + 1);
    console.log("PASS a refused request is recorded once");
  });

const manyAnswers = (server: Server, { open }: Site) =>
  Effect.gen(function* endWhileRestarting() {
    const now = yield* open;
    const times: number[] = [];
    const refused: (number | undefined)[] = [];
    let whole = 0;
    const over = yield* Deferred.make<true>();
    const caller = Effect.gen(function* askAgain() {
      const name = randomUUID();
      while (!Deferred.isDoneUnsafe(over)) {
        const { reply, ms } = yield* now.ask(name);
        times.push(ms);
        if (reply) {
          refused.push(reply.status);
        } else {
          whole += 1;
        }
        yield* Effect.sleep("20 millis");
      }
    });
    // Callers are being answered again, so the next restart meets answers.
    const answering = Effect.suspend(() => {
      const before = whole;
      return waitFor("answers arrive", () => whole >= before + 5);
    });
    const restarts = Effect.gen(function* restartOften() {
      for (const stop of [
        server.stop,
        server.crash,
        server.stop,
        server.crash,
      ]) {
        yield* answering;
        yield* Effect.promise(stop);
        yield* Effect.promise(server.start);
      }
      yield* answering;
      yield* Deferred.succeed(over, true);
    });
    const callers = Array.from({ length: 40 }, () => caller);
    yield* Effect.all([restarts, ...callers], { concurrency: "unbounded" });
    assert.deepEqual(now.faults, []);
    const answers = now.sent.length;
    assert.equal(whole, answers, "every answer sent reached its caller");
    // An outage may say "not now", never "sign in again".
    assert.ok(refused.every((status) => status === 503 || status === 429));
    const expected = { open: 0, tokens: answers * tokens };
    assert.deepEqual(yield* now.booked, expected);
    while ((yield* now.outbox.flush) > 0) {
      // Deliver everything to Ledger.
    }
    assert.deepEqual(
      yield* now.sql`SELECT count(*)::int AS n FROM ledger_attempts
        WHERE turn->>'status'='ok'`,
      [{ n: answers }]
    );
    console.log(
      `PASS ${answers} answers over 4 restarts, each booked once, the slowest ${Math.max(...times)} ms, refused ${refused.length}`
    );
  });

const theEnd = ({ next, open }: Site) =>
  Effect.gen(function* stopTheWriter() {
    const old = yield* open;
    const { sql } = old;
    yield* waitInCommit;
    // Another writer takes over during the outage. The old one books nothing.
    next.strike = {
      at: "terminal",
      point: "unsaved",
      meanwhile: Effect.gen(function* takeOver() {
        const other = yield* SqlClient.SqlClient;
        yield* other`UPDATE pool_leases SET expires_at=clock_timestamp()`;
        yield* acquire(pool, randomUUID(), 1);
      }),
    };
    const late = yield* old.ask();
    assert.deepEqual(late.reply, unavailable);
    assert.deepEqual(old.faults, ["settlement_failed"]);
    assert.deepEqual(
      yield* sql`SELECT jsonb_array_length(body::jsonb->'active') AS open
        FROM gateway_route_state`,
      [{ open: 1 }]
    );
    const successor = yield* open;
    const recovered = { open: 0, tokens: old.estimate };
    assert.deepEqual(yield* successor.booked, recovered);
    console.log("PASS a writer that was replaced meanwhile books nothing");

    // A failure that isn't an outage ends the writer at once, as before.
    yield* sql`ALTER TABLE gateway_outbox RENAME COLUMN ready TO other`;
    const broken = yield* successor.ask();
    assert.deepEqual(broken.reply, unavailable);
    assert.deepEqual(successor.faults, ["settlement_failed"]);
    assert.ok(broken.ms < 2000, `${broken.ms} ms`);
    yield* sql`ALTER TABLE gateway_outbox RENAME COLUMN other TO ready`;
    console.log("PASS a broken table is no outage");

    // A database that stays away ends the writer at its 15 seconds.
    yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp()`;
    const last = yield* open;
    next.strike = {
      at: "terminal",
      point: "inside",
      meanwhile: Effect.sleep("16 seconds"),
    };
    const away = yield* last.ask();
    assert.deepEqual(away.reply, unavailable);
    assert.equal(last.faults[0], "settlement_deadline");
    assert.ok(away.ms >= 14_900 && away.ms < 16_000, `${away.ms} ms`);
    console.log(`PASS a database that stays away: ${away.ms} ms`);
  });

const onItsOwnServer = async (
  proof: (
    server: Server,
    where: Site
  ) => Effect.Effect<void, unknown, SqlClient.SqlClient | Scope.Scope>,
  packets: boolean
) => {
  const disposable = await disposableServer();
  if (!disposable) {
    return;
  }
  const { port, server } = disposable;
  try {
    await Effect.runPromise(
      Effect.gen(function* struck() {
        const where = yield* site(server, port, packets);
        yield* createLeaseTable.pipe(
          Effect.andThen(proof(server, where)),
          Effect.provide(where.writer)
        );
      }).pipe(Effect.scoped)
    );
  } finally {
    await server.remove();
  }
};

const proveEach = async (packets: boolean) => {
  console.log(packets ? "Lease checks in packets:" : "Lease checks alone:");
  await Promise.all([
    onItsOwnServer((_, where) => everyPoint(where), packets),
    onItsOwnServer(manyAnswers, packets),
    onItsOwnServer((_, where) => theEnd(where), packets),
  ]);
};

export const proveBookingRestarts = async () => {
  await proveEach(false);
  await proveEach(true);
};

if (import.meta.main) {
  await proveBookingRestarts();
}
