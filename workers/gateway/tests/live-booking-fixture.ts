// One writer behind a relay in front of a real PostgreSQL that can be struck at
// a chosen point of the next booking. Only Access and the provider are made up.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect, createServer } from "node:net";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import { acquire, check } from "iii-effect-adapters/generation";
import type { Route } from "pool-routing";

import { makeRouter } from "../src/routing/router.ts";
import type { Ticket } from "../src/routing/router.ts";
import { authorization } from "../src/team/dispatch.ts";
import { openOutbox } from "../src/team/outbox.ts";
import { parseInference } from "../src/team/request.ts";
import type { Refusal } from "../src/team/transport.ts";
import type { Unresolved } from "../src/team/unresolved.ts";
import { writerDatabase } from "../src/team/writer-database.ts";
import type { Server } from "./live-database-restart.ts";

export const pool = "example";
/** What every made-up answer used. */
export const tokens = 27;
const answer =
  'data: {"type":"response.completed","response":{"usage":{"input_tokens":20,"output_tokens":7}}}\n\n';
/** What every account has, unless a test takes it. */
export const plenty = 1_000_000_000;
const reserved = 1000;

export interface Strike {
  /** `answer` is before the booking, `begin` the admission, `note` just before
   * a first refusal is noted for good. The others are the stage just written. */
  readonly at:
    | "answer"
    | "begin"
    | "note"
    | "terminal"
    | "reselecting"
    | "retried";
  /** `inside`: the session ends before COMMIT. `unsaved`: during COMMIT, before
   * it is saved. `saved`: it was saved, and the answer never arrives. */
  readonly point: "inside" | "unsaved" | "saved";
  /** Nobody gets through until `meanwhile` is done. */
  readonly meanwhile?: Effect.Effect<void, unknown, SqlClient.SqlClient>;
}

interface Next {
  strike: Strike | undefined;
  /** What every account still has. */
  remaining: number;
}

interface Line {
  closed: boolean;
  saved: (() => void) | undefined;
}

const relayTo = (port: number, line: Line) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const relay = createServer((client) => {
        const database = connect({ host: "127.0.0.1", port });
        const end = () => {
          client.destroy();
          database.destroy();
        };
        for (const side of [client, database]) {
          side.on("error", end);
          side.on("close", end);
        }
        if (line.closed) {
          end();
          return;
        }
        client.pipe(database);
        database.on("data", (bytes: Buffer) => {
          if (line.saved && bytes.includes("COMMIT\0")) {
            line.saved();
            line.saved = undefined;
          } else {
            client.write(bytes);
          }
        });
      });
      relay.listen(0, "127.0.0.1");
      await once(relay, "listening");
      const { port: open } = Schema.decodeUnknownSync(
        Schema.Struct({ port: Schema.Int })
      )(relay.address());
      return { relay, port: open };
    }),
    ({ relay }) => Effect.sync(() => relay.close())
  );

const oneSession = (port: number) =>
  PgClient.layer({
    host: "127.0.0.1",
    database: "postgres",
    username: "postgres",
    password: Redacted.make("unused"),
    port,
    connectTimeout: "3 seconds",
    maxConnections: 1,
  });

const inventory = (observedAt: number, remaining: number) =>
  ["one", "two", "three", "four"].map((account): Route => ({
    provider: "lab",
    model: "version",
    account,
    aliases: [],
    restriction: null,
    connected: true,
    healthy: true,
    observedAt,
    maxStreams: 100,
    billing: "quota",
    windows: [
      {
        bucket: account,
        unit: "tokens",
        kind: "quota",
        shared: false,
        observedAt,
        resetAt: observedAt + 3_600_000,
        periodMs: 3_600_000,
        limit: plenty,
        remaining,
      },
    ],
  }));

const answers = SqlClient.SqlClient.use((sql) => sql`SELECT 1`).pipe(
  Effect.isSuccess
);

/** With `packets` the lease checks travel with the route's own statements, as in the
 * managed writer. */
export const site = (server: Server, port: number, packets = false) =>
  Effect.gen(function* struckSite() {
    const line: Line = { closed: false, saved: undefined };
    const { port: relayed } = yield* relayTo(port, line);
    // A second way in, past the relay, whose one session can hold a lock.
    const direct = yield* Layer.build(oneSession(port));
    yield* waitFor(
      "the database answers",
      answers.pipe(Effect.provideContext(direct))
    );
    const key = Redacted.make(randomUUID());
    const expiresAt = Date.now() + 600_000;
    const next: Next = { strike: undefined, remaining: plenty };
    const scope = yield* Effect.scope;
    // The server's return must not hold up the write it struck.
    const later = <A, E>(work: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      work.pipe(
        Effect.provideContext(direct),
        Effect.orDie,
        Effect.uninterruptible,
        Effect.forkIn(scope)
      );
    const back = ({ meanwhile }: Strike) =>
      Effect.gen(function* restart() {
        yield* Effect.sleep("300 millis");
        yield* Effect.promise(server.start);
        if (meanwhile) {
          yield* waitFor(
            "the database is back",
            answers.pipe(Effect.provideContext(direct))
          );
          yield* meanwhile;
        }
        line.closed = false;
      });
    const crash = (strike: Strike) =>
      Effect.gen(function* crashNow() {
        line.closed = strike.meanwhile !== undefined;
        yield* Effect.promise(server.crash);
        yield* back(strike);
      });
    const run = Effect.runForkWith(direct);
    const hit = (at: Strike["at"]) =>
      Effect.gen(function* strikeNow() {
        const { strike } = next;
        if (strike?.at !== at) {
          return;
        }
        next.strike = undefined;
        if (strike.point === "inside") {
          line.closed = strike.meanwhile !== undefined;
          yield* Effect.promise(server.stop);
          yield* later(back(strike));
        } else if (strike.point === "saved") {
          line.saved = () => {
            run(crash(strike));
          };
        } else {
          const sql = yield* SqlClient.SqlClient.pipe(
            Effect.provideContext(direct)
          );
          yield* sql`SELECT pg_advisory_lock(87)`.pipe(
            Effect.provideContext(direct),
            Effect.orDie
          );
          yield* later(
            waitFor(
              "the booking waits inside COMMIT",
              sql`SELECT 1 FROM pg_stat_activity
                WHERE query='COMMIT' AND wait_event='advisory'`.pipe(
                Effect.orDie,
                Effect.map((rows) => rows.length === 1)
              )
            ).pipe(Effect.andThen(crash(strike)))
          );
        }
      });

    const open = Effect.gen(function* openWriter() {
      const sql = yield* SqlClient.SqlClient;
      const token = yield* acquire(pool, randomUUID(), 600_000);
      const observedAt = Date.now() - 500;
      const router = makeRouter({
        pool,
        key,
        generation: token.generation,
        check: check(token),
        ...(packets && { lease: token }),
        inventory: Effect.sync(() => inventory(observedAt, next.remaining)),
        maxQueue: 512,
        maxWaitMs: 5000,
        pinMs: 60_000,
        maxAgeMs: 3_000_000,
      });
      yield* router.initialize;
      yield* router.recover;
      const outbox = yield* openOutbox(token);
      const faults: Unresolved[] = [];
      const sent: Pick<Ticket, "id" | "account">[] = [];
      const begun: string[] = [];
      const refusals: (() => Response)[] = [];
      const runPromise = Effect.runPromiseWith(
        yield* Effect.context<SqlClient.SqlClient>()
      );
      const authorize = authorization({
        router,
        fault: (phase) =>
          Effect.sync(() => {
            faults.push(phase);
          }),
        stopped: () => faults.length > 0,
        fresh: () => true,
        restored: Effect.succeed(true),
        check: check(token),
        run: async (task, signal) => await runPromise(task, { signal }),
        reserve: { tokens: reserved, micros: 0, basisPoints: 0 },
        access: {
          verify: async (caller) =>
            await Promise.resolve({
              caller,
              expiresAt,
              credential: caller,
              team: "team",
              admin: false,
              maxConcurrent: 1,
              entitlements: [],
            }),
        },
        proxy: {
          dispatch: async (ticket) => {
            const refused = refusals.pop();
            if (refused) {
              return refused();
            }
            sent.push(ticket);
            await runPromise(hit("answer"));
            return new Response(answer, {
              headers: { "content-type": "text/event-stream" },
            });
          },
        },
        outbox: {
          refuse: outbox.refuse,
          begin: (ticket, ...rest) =>
            outbox.begin(ticket, ...rest).pipe(
              Effect.andThen(() => {
                begun.push(ticket.id);
                return hit("begin");
              })
            ),
          finish: (id, status, usage, stage, caller) =>
            (status === "throttled" && stage === undefined
              ? hit("note")
              : Effect.void
            ).pipe(
              Effect.andThen(outbox.finish(id, status, usage, stage, caller)),
              Effect.tap(hit(stage ?? "terminal"))
            ),
        },
      });
      const request = parseInference(
        "/v1/responses",
        Buffer.from('{"model":"version","stream":true}'),
        false
      );
      assert.ok(request);
      const ask = (caller: string = randomUUID()) =>
        Effect.promise(async () => {
          const { signal } = new AbortController();
          const authorized = await authorize(caller, signal);
          const began = performance.now();
          const reply: Refusal | undefined = await authorized.dispatch(
            request,
            {
              signal,
              write: async () => {
                await Promise.resolve();
              },
            }
          );
          return { reply, ms: Math.round(performance.now() - began) };
        });
      const booked = router.snapshot.pipe(
        Effect.map(({ charges, streams }) => ({
          open: streams.reduce((sum, { count }) => sum + count, 0),
          tokens: charges.reduce((sum, { amount }) => sum + amount, 0),
        }))
      );
      return {
        ask,
        begun,
        booked,
        /** What a request counts as long as nobody knows what it used. */
        estimate: request.bytes + reserved,
        faults,
        outbox,
        refusals,
        sent,
        sql,
      };
    });
    // The writer's own client, with its timeouts.
    const writer = writerDatabase(
      Redacted.make(`postgres://postgres@127.0.0.1:${relayed}/postgres`)
    );
    return { next, open, writer };
  });

/** Holds a COMMIT while somebody else has lock 87, as `unsaved` needs it. */
export const waitInCommit = Effect.gen(function* deferTrigger() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE FUNCTION wait_in_commit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock_shared(87); RETURN NULL; END $$`;
  yield* sql`CREATE CONSTRAINT TRIGGER wait_in_commit AFTER INSERT OR UPDATE ON gateway_outbox
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wait_in_commit()`;
});
