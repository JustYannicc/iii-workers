import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer, Schema } from "effect";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { quarter, Seal } from "ledger/contracts";
import type { Delivery } from "ledger/contracts";
import { day } from "ledger/ingest";
import { vi } from "vitest";

import type { DirectoryEvidence } from "../src/team/contributions.ts";
import { coverage } from "../src/team/usage-coverage.ts";
import { completed, provisional } from "../src/team/usage-turn.ts";

export const directory = {
  directoryRevision: 1,
  directoryHistory: "a".repeat(64),
};
export const usage = {
  input: 7,
  output: 2,
  cacheRead: null,
  cacheWrite: null,
  firstTokenMs: null,
  generationMs: null,
  failed: false,
};

export const start = Date.UTC(2026, 0, 1);
export const end = start + day;
const strict = Schema.decodeUnknownSync(Seal, { onExcessProperty: "error" });
// Only the database clock is simulated. Run the writer's confirmation and
// freeze paths, including the case where sealing trails the clock by a day.
export const writer = (first = start, zone = "UTC") => {
  vi.stubEnv("LEDGER_ZONE", zone);
  const history = coverage(first);
  let millis = first;
  const db = sqlLayer({ dialect: "postgres" }).pipe(
    Layer.provide(
      testLayer({
        intercept: ({ functionId, payload }) => {
          assert.equal(functionId, "database::query");
          assert.match(JSON.stringify(payload), /clock_timestamp/u);
          return Effect.succeed({
            columns: [{ name: "millis", type: "float8" }],
            rows: [{ millis }],
            row_count: 1,
            truncated: false,
          });
        },
      })
    )
  );
  const admit = async (
    bucket: number,
    owner: string,
    evidence: DirectoryEvidence | null = directory
  ) => {
    millis = bucket + 1000;
    const delivery = Effect.runSync(
      provisional(
        {
          id: randomUUID(),
          provider: "lab",
          model: "small",
          peakStreams: 1,
        },
        "alpha",
        bucket,
        0
      )
    );
    await Effect.runPromise(
      history
        .reserve(delivery, owner, evidence ?? undefined)
        .pipe(Effect.provide(db))
    );
    return delivery;
  };
  const settle = async (delivery: Delivery, owner: string) => {
    await Effect.runPromise(
      history.settle(delivery, owner).pipe(Effect.provide(db))
    );
  };
  const add = async (
    bucket: number,
    owner: string,
    evidence: DirectoryEvidence | null = directory
  ) => {
    const delivery = await admit(bucket, owner, evidence);
    await settle(Effect.runSync(completed(delivery, "ok", true, usage)), owner);
  };
  const close = (to = end) => {
    history.observe(to);
    while (history.next < to - quarter) {
      const earlier = history.candidate();
      assert.ok(earlier);
      assert.equal(earlier.certificate.witnessVersion, 1);
      assert.ok(!Object.hasOwn(earlier.certificate, "poolDaySafe"));
      history.advance(true);
    }
    const last = history.candidate();
    assert.ok(last);
    assert.deepEqual(history.candidate(), last);
    history.advance(true);
    return strict(last.certificate);
  };
  return { history, admit, settle, add, close };
};
