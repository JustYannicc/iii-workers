// An operator's declaration of the accounts outlives an upgrade and the way back. Its schema is
// compared with the other documents. The rules beside the schema are asked here.
import assert from "node:assert/strict";

import { pool, start } from "./database.ts";
import type { Release } from "./release.ts";

const slot = { service: false, inactive: false };
const models = (model: string) => [{ model, restricted: false }] as const;
const accounts = [
  {
    ...slot,
    account: "claude-full",
    provider: "claude",
    bucket: "one",
    shared: false,
    models: models("claude-opus-5-6"),
    claudeWindows: ["five_hour", "seven_day", "seven_day_fable"],
  },
  {
    ...slot,
    account: "claude-week",
    provider: "claude",
    bucket: "two",
    shared: false,
    models: models("claude-opus-5-6"),
    claudeWindows: ["seven_day"],
  },
  {
    ...slot,
    account: "codex-full",
    provider: "codex",
    bucket: "three",
    shared: false,
    models: models("gpt-6-astra"),
  },
  {
    ...slot,
    account: "codex-week",
    provider: "codex",
    bucket: "four",
    shared: false,
    models: models("gpt-6-astra"),
    codexWindows: ["secondary"],
  },
  {
    ...slot,
    account: "paid",
    provider: "gemini-api",
    service: true,
    bucket: "project",
    shared: true,
    models: models("gemini-3.6-flash"),
  },
  {
    ...slot,
    account: "unmeasured",
    provider: "xai",
    unsupported: true,
    models: models("grok"),
  },
] as const;

/** Every kind of account, for as long as `writes` lets a declaration run. */
export const declarationsAcross = (writes: Release, reads: Release) => {
  const read = (release: Release) =>
    release.expectations.expectedOperatorQuota(
      {
        pool,
        generation: 1,
        revision: 0,
        exclusions: [],
        now: start,
        maxAgeMs: 60_000,
        slots: accounts.map(({ account, provider, service, inactive }) => ({
          account,
          provider,
          service,
          inactive,
        })),
      },
      {
        schema: "pool-expected-inventory-v1",
        pool,
        validFrom: start,
        validUntil: start + writes.expectations.inventoryLifetime,
        accounts,
      }
    );
  const expected = read(writes);
  assert.equal(expected?.length, accounts.length);
  assert.deepEqual(read(reads), expected);
};
