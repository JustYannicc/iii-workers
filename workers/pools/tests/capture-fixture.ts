import { generateKeyPairSync, sign } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect } from "effect";
import { quarter } from "ledger/contracts";
import { telemetryScope } from "pool-restore/telemetry";
import { afterEach } from "vitest";

import { operatorWriter, proposal } from "../src/capture/operator.ts";
import { hour, pinMessage } from "../src/capture/pin.ts";
import { messageFor } from "../src/capture/snapshot.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

export const token = { pool: "example", owner: "writer", generation: 1 };
export const example = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "capture-"));
  dirs.push(dir);
  const file = (name: string) => path.join(dir, name);
  const pending = proposal(token, "initial", Date.now() - hour);
  const { slot, cutoffId } = pending;
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const trust = {
    pool: token.pool,
    publicKey: publicKey
      .export({ type: "spki", format: "der" })
      .toString("hex"),
    maxAgeMs: hour,
  };
  const signature = (message: string) =>
    sign(null, Buffer.from(message), privateKey).toString("hex");
  const coverage = {
    pool: token.pool,
    intervalDays: 30,
    firstBucket: slot - 2 * quarter,
  };
  const data = {
    capturedAtMs: slot,
    fencedAtMs: slot,
    telemetry: {
      counts: { seals: 2, attempts: 0, outbox: 0, rates: 0 },
      seals: [slot - 2 * quarter, slot - quarter].map((bucket) => ({
        bucket,
        digest: telemetryScope("example"),
      })),
      deliveries: [],
      rates: [],
    },
  };
  const message = messageFor(coverage, cutoffId, data);
  const evidence = { message, signature: signature(message) };
  const fields = { capturedAtMs: slot, cutoffId };
  const pin = {
    ...fields,
    signature: signature(pinMessage(token.pool, fields)),
  };
  const active = { value: true };
  const current = () => active.value;
  const pins = operatorWriter(dir, pending, current);
  const arm = () => {
    copyFileSync(file("challenge"), file("arm"));
  };
  const request = {
    pins,
    pending,
    key: privateKey,
    current,
    authorize: Effect.void,
    put: () => Effect.succeed({ duplicate: false }),
    confirmed: () => Effect.void,
  };
  const published = () =>
    existsSync(file("pin")) ? readFileSync(file("pin"), "utf-8") : undefined;
  return {
    dir,
    file,
    pending,
    coverage,
    data,
    pin,
    trust,
    signature,
    evidence,
    active,
    pins,
    arm,
    request,
    published,
  };
};
