// How often one request waits for the database. The pool admits one request at
// a time, so each round trip here costs every waiting request its delay. A
// database 2 ms away leaves room for about 27 of them in one turn.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { waitFor } from "iii-effect";
import { test } from "vitest";

import { parseInference } from "../src/team/request.ts";
import { packetReader, transactions } from "./postgres-packets.ts";
import { accessKey, owner } from "./team-managed-owner.ts";
import { postgresWithFaults } from "./team-postgres.ts";
import { proxySocket } from "./team-takeover.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";

// The most round trips each of a turn's transactions may take, with BEGIN and
// COMMIT. Access's check of a key adds up to six: access/tests/key-check-trips.
const most = { admission: 5, "last check": 4, settlement: 5 } as const;
const mostInATurn = 20 - 6;
// Before the questions travelled together one request asked as many. Fewer round
// trips must never be bought with more questions.
const mostQuestions = 40;

const routeLock = /FROM gateway_route_state\s+WHERE pool = \$1 FOR UPDATE/u;
const kindOf = (
  trips: readonly (readonly string[])[]
): keyof typeof most | undefined => {
  const all = trips.flat();
  if (!all.some((text) => routeLock.test(text))) {
    return;
  }
  if (all.some((text) => text.includes("INSERT INTO gateway_outbox"))) {
    return "admission";
  }
  return all.some((text) => text.includes("UPDATE gateway_outbox"))
    ? "settlement"
    : "last check";
};

const shown = (trips: readonly (readonly string[])[]) =>
  trips
    .map((trip) =>
      trip.map((text) => text.replaceAll(/\s+/gu, " ").slice(0, 90)).join(" | ")
    )
    .join("\n");

test("one request waits for the database only a few times in its turn", async () => {
  const read = packetReader();
  const trips: (readonly string[])[] = [];
  await Effect.runPromise(
    Effect.gen(function* oneRequest() {
      const config = {
        ...configFor(yield* directory),
        ttlMs: 30_000,
        renewMs: 5000,
        pauseMs: 10_000,
      };
      const proxy = yield* proxySocket(config);
      const active = yield* owner(config, yield* vaultFixture, 1);
      const request = parseInference(
        "/v1/responses",
        Buffer.from('{"model":"version","stream":true}'),
        false
      );
      assert.ok(request);
      const from = trips.length;
      const turn = yield* Effect.forkChild(
        Effect.promise(async (signal) => {
          const caller = await active.door.authorize(accessKey(), signal);
          return await caller.dispatch(request, {
            signal,
            write: async () => {
              await Promise.resolve();
            },
          });
        })
      );
      yield* waitFor("the answer begins", () => proxy.answering());
      proxy.resume();
      assert.equal(yield* Fiber.join(turn), undefined);
      const seen = transactions(trips.slice(from)).flatMap((each) => {
        const kind = kindOf(each);
        return kind ? [{ kind, each }] : [];
      });
      assert.deepEqual(
        seen.map(({ kind }) => kind),
        ["admission", "last check", "settlement"]
      );
      const inTurn = seen.reduce((sum, { each }) => sum + each.length, 0);
      const control = /^(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/u;
      const all = trips
        .slice(from)
        .flat()
        .filter((text) => !control.test(text)).length;
      console.log(
        `one request: ${seen.map(({ each, kind }) => `${kind} ${each.length}`).join(", ")}, ${inTurn} round trips in its turn beside the key check, ${all} questions in all`
      );
      for (const { kind, each } of seen) {
        assert.ok(
          each.length <= most[kind],
          `${kind}: ${each.length} round trips, at most ${most[kind]}\n${shown(each)}`
        );
      }
      assert.ok(inTurn <= mostInATurn);
      assert.ok(
        all <= mostQuestions,
        `${all} questions, at most ${mostQuestions}`
      );
      yield* Fiber.interrupt(active.service);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        postgresWithFaults({
          onPacket: (packet) => {
            trips.push(read(packet));
          },
        })
      )
    )
  );
});
