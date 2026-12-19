import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { Effect, Schema } from "effect";
import { check } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import { boundAccessClient, isAccessDenied } from "../src/client.ts";
import { DeniedError } from "../src/error.ts";
import { consumeTools } from "../src/keys.ts";
import { listeners } from "../src/server.ts";
import { store } from "../src/store.ts";
import { SettingsSchema } from "../src/trust.ts";

// Exercise the same directory through two independent listeners and SQL pools.
export const toolsClaims = (
  file: string,
  token: Generation,
  port: number,
  key: string,
  expired: string
) =>
  Effect.gen(function* exerciseClaims() {
    const settings: unknown = JSON.parse(readFileSync(file, "utf-8"));
    assert.ok(Schema.is(SettingsSchema)(settings));
    const { policy } = settings;
    let checks = 0;
    const rollback = store(
      policy,
      Effect.gen(function* fence() {
        yield* check(token);
        checks += 1;
        if (checks === 2) {
          return yield* Effect.fail(new DeniedError(503));
        }
      })
    );
    const failure = yield* Effect.flip(
      rollback.transact((tx) => consumeTools(tx, key))
    );
    assert.equal(checks, 2);
    assert.equal(failure.status, 503);
    const directory = store(policy, check(token));
    const { api } = yield* listeners(token, settings, 0, 0);
    const address = api.address();
    assert.ok(address !== null && !Schema.is(Schema.String)(address));
    const first = boundAccessClient(port, token);
    const second = boundAccessClient(address.port, token);
    const prior = yield* Effect.promise(
      async () => await first.verifyTools(key)
    );
    const other = yield* Effect.promise(
      async () => await second.verifyTools(expired)
    );
    yield* directory.transact((tx) => {
      const entry = tx.state.credentials.find(
        (item) => item.id === other.credential
      );
      assert.ok(entry);
      entry.expiresAt = tx.now;
    });
    yield* Effect.promise(async () => {
      await assert.rejects(first.consumeTools(expired), isAccessDenied);
      const claims = await Promise.allSettled(
        Array.from(
          { length: 12 },
          async (_, index) =>
            await (index % 2 === 0 ? first : second).consumeTools(key)
        )
      );
      const winners = claims.filter((result) => result.status === "fulfilled");
      assert.equal(winners.length, 1);
      const winner = winners[0]?.value;
      assert.ok(winner);
      // The independent directory writer invalidated the earlier history.
      // Compare stable fields without printing either private reply on failure.
      const { directoryHistory: before, ...expected } = prior;
      const { directoryHistory: after, ...actual } = winner;
      assert.ok(
        before !== undefined && after !== undefined && before !== after
      );
      assert.ok(expected.directoryRevision !== undefined);
      assert.ok(isDeepStrictEqual(actual, expected));
      assert.ok(
        claims.every(
          (result) =>
            result.status === "fulfilled" || isAccessDenied(result.reason)
        )
      );
      await assert.rejects(second.verifyTools(key), isAccessDenied);
      await assert.rejects(first.consumeTools(key), isAccessDenied);
    });
  });
