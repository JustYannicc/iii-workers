// Synthetic signed captures and an in-memory evidence table for the intake's
// tests. Keys are generated per run; nothing here is a real issuer or pool.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";

import { Effect, Layer } from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient } from "effect/sql";
import { cutoffMessage } from "pool-restore";
import { telemetryMessage, telemetryScope } from "pool-restore/telemetry";
import type { Telemetry } from "pool-restore/telemetry";

import type { IntakeTrust } from "../src/evidence-trust.ts";
import { reportClient } from "./report-client.ts";

export const hour = 3_600_000;
const issuerKeys = generateKeyPairSync("ed25519");
export const otherKeys = generateKeyPairSync("ed25519");
const hex = (key: KeyObject) =>
  key.export({ type: "spki", format: "der" }).toString("hex");

export const trust: IntakeTrust = {
  pool: "example",
  publicKey: hex(issuerKeys.publicKey),
  firstBucket: 0,
  intervalDays: 181,
  maxAgeMs: 2 * hour,
};

export const empty: Telemetry = {
  counts: { attempts: 0, outbox: 0, seals: 0, rates: 0 },
  deliveries: [],
  seals: [],
  rates: [],
};

export const newId = () => randomBytes(32).toString("hex");

export interface Signed {
  readonly message: string;
  readonly signature: string;
  readonly cutoffId: string;
}

export const signWith = (
  message: string,
  key: KeyObject = issuerKeys.privateKey
) => sign(null, Buffer.from(message, "utf-8"), key).toString("hex");

/** A capture as the issuer would sign it, with any one field changed. */
export const capture = (
  changes: {
    readonly cutoffId?: string;
    readonly fencedAtMs?: number;
    readonly capturedAtMs?: number;
    readonly pool?: string;
    readonly firstBucket?: number;
    readonly intervalDays?: number;
    readonly telemetry?: Telemetry;
    readonly domain?: "access";
    readonly key?: KeyObject;
  } = {}
): Signed => {
  const fencedAtMs = changes.fencedAtMs ?? Date.now() - 60_000;
  const cutoff = {
    scope: telemetryScope(changes.pool ?? trust.pool),
    cutoffId: changes.cutoffId ?? newId(),
    fencedAtMs,
    capturedAtMs: changes.capturedAtMs ?? fencedAtMs + 10,
  };
  const message =
    changes.domain === "access"
      ? cutoffMessage("access", cutoff, { version: 1 })
      : telemetryMessage(
          cutoff,
          {
            pool: changes.pool ?? trust.pool,
            firstBucket: changes.firstBucket ?? trust.firstBucket,
            intervalDays: changes.intervalDays ?? trust.intervalDays,
          },
          changes.telemetry ?? empty
        );
  return {
    message,
    signature: signWith(message, changes.key),
    cutoffId: cutoff.cutoffId,
  };
};

interface Row {
  readonly fenced: number;
  readonly digest: string;
  readonly message: string;
}

/** The intake's three statements against an in-memory table. Every statement
 * the intake sends is recorded; `fail` makes each one die with that text. */
export const memoryDatabase = (fail?: string) => {
  const rows = new Map<string, Row>();
  const statements: string[] = [];
  const execute = (sql: string, params: readonly unknown[]) =>
    Effect.suspend((): Effect.Effect<readonly object[]> => {
      const text = sql.trimStart();
      statements.push(text);
      if (fail !== undefined) {
        return Effect.die(new Error(fail));
      }
      if (text.startsWith("INSERT INTO ledger_evidence")) {
        const [id, , fenced, digest, message] = params.map(String);
        if (id === undefined || rows.has(id)) {
          return Effect.succeed([]);
        }
        rows.set(id, {
          fenced: Number(fenced),
          digest: digest ?? "",
          message: message ?? "",
        });
        return Effect.succeed([{ inserted: 1 }]);
      }
      if (text.startsWith("DELETE FROM ledger_evidence")) {
        const oldest = Number(params[0]);
        for (const [id, row] of rows) {
          if (row.fenced < oldest) {
            rows.delete(id);
          }
        }
        return Effect.succeed([]);
      }
      if (text.startsWith("SELECT")) {
        const [digest, id] = params.map(String);
        const row = id === undefined ? undefined : rows.get(id);
        return Effect.succeed(
          row === undefined ? [] : [{ same: row.digest === digest }]
        );
      }
      return Effect.die(new Error("unexpected statement"));
    });
  const layer = Layer.effect(SqlClient.SqlClient)(reportClient(execute)).pipe(
    Layer.provide(Reactivity.layer)
  );
  return { rows, statements, layer };
};
