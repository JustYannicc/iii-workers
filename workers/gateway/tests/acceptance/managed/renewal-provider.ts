import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import { vaultRequest } from "./drill-swap-vault.ts";

const exchange = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      account: Schema.Literals(["a1", "a2"]),
    })
  )
);

export const issue = (state: string, body: string) => {
  const { account } = exchange(body);
  appendFileSync(path.join(state, "exchanges"), `${account}\n`);
  return randomBytes(48).toString("base64url");
};

// A normal read must fail for a held slot. Compare the exact value with
// the one-use readiness probe and return only equality to the harness.
const readback = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      socket: Schema.String,
      digest: Schema.String,
      account: Schema.String,
    })
  )
);
export const verifyClaim = async (
  state: string,
  key: string,
  probe: string | string[] | undefined
) => {
  const file = path.join(state, "readback.json");
  if (!existsSync(file)) {
    return true;
  }
  if (!Schema.is(Schema.String)(probe)) {
    return false;
  }
  const expected = readback(readFileSync(file, "utf-8"));
  const result = await vaultRequest(
    key,
    expected.socket,
    expected.account,
    "",
    "",
    { "x-pool-probe": probe }
  );
  const matches =
    result.status === 200 &&
    createHash("sha256").update(result.body).digest("hex") === expected.digest;
  writeFileSync(path.join(state, "readback-result"), String(matches));
  return matches;
};

// Supply healthy input even after a crash. Only the writer knows the hold.
export const healthySnapshot = (
  routes: readonly {
    account: string;
    provider: string;
    windows: readonly Record<string, string | number | boolean>[];
  }[]
) => {
  const at = Date.now();
  return {
    inventory: routes.map((route) => ({
      ...route,
      observedAt: at,
      windows: ["primary", "secondary"].map((suffix) => ({
        ...route.windows[0],
        bucket: `${route.account}-${suffix}`,
        observedAt: at,
      })),
    })),
    capabilities: routes.map(({ account, provider }) => ({
      account,
      provider,
      method: "loopback",
      status: "connected",
      observedAt: at,
    })),
  };
};
