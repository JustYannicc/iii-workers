import { readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import { UnmeasuredProvider } from "health-contract/view";

import { proxyClient } from "../proxy/client.ts";
import type { Route } from "../proxy/client.ts";
import { parseAccounts } from "./config-accounts.ts";
import type { Slot } from "./config-accounts.ts";
import {
  agrees,
  decodeInventory,
  inventoryBytes,
  proxyInventoryBytes,
} from "./operator-inventory.ts";
import { validDraft } from "./quota-expectations.ts";
import { capabilitiesCurrent } from "./quota-sampling.ts";
import { matchesInventory } from "./readiness.ts";

export class MissingSubscriptionWindowsError extends Error {
  override readonly name = "MissingSubscriptionWindowsError";
  readonly count: number;

  constructor(count: number) {
    super("Subscription quota windows missing");
    this.count = count;
  }
}

const incomplete = () => new Error("Incomplete inventory");

const input = (file: string | undefined) => {
  if (file === undefined || !path.isAbsolute(file)) {
    throw incomplete();
  }
  return readFileSync(file, "utf-8").trim();
};

const pinned = ({ account, provider, service, inactive }: Slot) => ({
  account,
  provider,
  service: service === true,
  inactive: inactive === true,
});

const accountDraft = (
  slot: ReturnType<typeof pinned>,
  rows: readonly Route[]
) => {
  const [row] = rows;
  if (!row) {
    throw incomplete();
  }
  const models = rows.map((r) => ({
    model: r.model,
    restricted: r.restriction !== null,
  }));
  if (Schema.is(UnmeasuredProvider)(slot.provider)) {
    return { ...slot, models, unsupported: true };
  }
  if (slot.service) {
    return { ...slot, models, shared: true, bucket: row.quotaScope };
  }
  const [first] = row.windows;
  if (!first) {
    throw incomplete();
  }
  const bucket = first.bucket.slice(0, first.bucket.lastIndexOf("-"));
  return {
    ...slot,
    models,
    bucket,
    shared: first.shared,
    ...(slot.provider === "claude" && {
      claudeWindows: [
        ...row.windows.map((w) => w.bucket.slice(bucket.length + 1)),
        // Declared even where it is missing: see requiredBuckets.
        ...(row.noWeek === true ? ["seven_day"] : []),
      ],
    }),
    ...(slot.provider === "codex" &&
      row.noSession === true && { codexWindows: ["secondary"] }),
  };
};

export const draftInventory = async (
  env: NodeJS.ProcessEnv,
  validFrom: number,
  validUntil: number
) => {
  const slots = parseAccounts(input(env.POOL_ACCOUNTS_FILE)).map(pinned);
  const proxy = proxyClient(
    env.POOL_PROXY_SOCKET ?? "",
    input(env.POOL_PROXY_KEY_FILE),
    slots
  );
  const { inventory: routes, capabilities } = await proxy.snapshot(
    AbortSignal.timeout(21_000),
    proxyInventoryBytes
  );
  const now = Date.now();
  if (!matchesInventory(slots, routes, false)) {
    throw incomplete();
  }
  const byAccount = Map.groupBy(routes, (r) => r.account);
  // Count slots once, even if several models lack the same windows.
  // Metered ceilings are configuration and need no signed-in subscription.
  const missing = capabilities.filter((row) => {
    if (row.provider !== "claude" && row.provider !== "codex") {
      return false;
    }
    const [week, session] =
      row.provider === "claude"
        ? ["seven_day", "five_hour"]
        : ["secondary", "primary"];
    return (
      row.status !== "connected" ||
      row.observedAt <= 0 ||
      !capabilitiesCurrent(row.observedAt, now) ||
      byAccount
        .get(row.account)
        ?.every(
          (route) =>
            route.connected &&
            (route.noWeek === true ||
              route.windows.some((w) => w.bucket.endsWith(`-${week}`))) &&
            (route.noSession === true ||
              route.windows.some((w) => w.bucket.endsWith(`-${session}`)))
        ) !== true
    );
  });
  if (missing.length > 0) {
    throw new MissingSubscriptionWindowsError(missing.length);
  }
  if (
    !capabilities.every(
      (row) => row.observedAt > 0 && capabilitiesCurrent(row.observedAt, now)
    )
  ) {
    throw incomplete();
  }
  const value = decodeInventory({
    schema: "pool-expected-inventory-v1",
    pool: env.POOL_NAME,
    validFrom,
    validUntil,
    accounts: slots.map((s) => accountDraft(s, byAccount.get(s.account) ?? [])),
  });
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (
    Buffer.byteLength(text) > inventoryBytes ||
    !agrees(value, routes, capabilities, "draft") ||
    !validDraft(value)
  ) {
    throw incomplete();
  }
  return {
    text,
    sources: value.accounts.map((a, i) =>
      "unsupported" in a
        ? `accounts[${i}] config: account, provider, service, inactive. Proxy: models, restricted, unsupported.`
        : `accounts[${i}] config: account, provider, service, inactive. Proxy: models, restricted, bucket${a.service ? ". Service policy: shared" : ", shared"}${a.claudeWindows ? ", claudeWindows" : ""}${a.codexWindows ? ", codexWindows" : ""}.`
    ),
  };
};
