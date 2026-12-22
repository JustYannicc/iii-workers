import { constants } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";

import { Effect, Schema } from "effect";
import { keepsBalances } from "watch/collector";

import type { Capability, Route } from "../proxy/client.ts";
import type { OperatorInventory } from "./quota-expectations.ts";
import { operatorInventory, windows } from "./quota-expectations.ts";
import { inertRoute } from "./quota-sampling.ts";

// 32 slots x 64 models x 3 KiB (including seven windows), plus 2 MiB.
export const proxyInventoryBytes = 8 * 1024 * 1024;
export const inventoryBytes = 1024 * 1024;
export const decodeInventory = Schema.decodeUnknownSync(operatorInventory, {
  onExcessProperty: "error",
});

const read = async (file: string) => {
  if (!path.isAbsolute(file)) {
    return;
  }
  const handle = await open(
    file,
    constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK
  );
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.geteuid?.() ||
      stat.mode % 4096 !== 384 ||
      stat.size > inventoryBytes
    ) {
      return;
    }
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stat.size) {
      return;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(0, bytesRead)
    );
    const value: unknown = JSON.parse(text);
    // All strings in this schema are whitespace-free. Require a round
    // trip so a duplicate key or rounded timestamp cannot change meaning.
    if (JSON.stringify(value) !== text.replaceAll(/[ \t\r\n]/gu, "")) {
      return;
    }
    return decodeInventory(value);
  } finally {
    await handle.close();
  }
};

export const readInventory = (file: string) =>
  Effect.tryPromise({
    try: async () => await read(file),
    catch: () => "invalid" as const,
  }).pipe(
    Effect.timeout(1000),
    Effect.catch(() => Effect.succeed(undefined))
  );

export const inventoryState = (
  value: OperatorInventory | undefined,
  now: number
) => {
  if (!value) {
    return "invalid";
  }
  const { validFrom, validUntil } = value;
  if (now < validFrom) {
    return "not_yet_valid";
  }
  if (now >= validUntil) {
    return "expired";
  }
  // Warn on the last scheduled opportunity even for short declarations.
  return validUntil - now <= 65_000 ||
    (validUntil - now) * 5 <= validUntil - validFrom
    ? "expires_soon"
    : "current";
};

// Check the declared restriction even if policy also disabled this model.
// A probe failure or missing peer can withhold all subscription windows.
// Only the matching capability can confirm that. Drafts have no such exception.
export const agrees = (
  value: OperatorInventory,
  routes: readonly Route[],
  capabilities: readonly Capability[] = [],
  mode: "sample" | "draft" = "sample"
) => {
  const accounts = Map.groupBy(routes, (r) => r.account);
  if (accounts.size !== value.accounts.length) {
    return false;
  }
  return value.accounts.every((account) => {
    const rows = accounts.get(account.account);
    const capability = capabilities.find(
      (row) =>
        row.account === account.account && row.provider === account.provider
    );
    const unsupported = "unsupported" in account;
    if (
      !rows ||
      rows.length !== account.models.length ||
      unsupported !== (capability?.status === "unsupported")
    ) {
      return false;
    }
    const withheld =
      mode === "sample" &&
      capability !== undefined &&
      !keepsBalances(capability.status);
    const buckets = unsupported ? undefined : windows(account);
    const models = new Map(account.models.map((m) => [m.model, m.restricted]));
    return rows.every((row) => {
      if (
        row.provider !== account.provider ||
        models.get(row.model) !== (row.restriction !== null) ||
        !models.delete(row.model)
      ) {
        return false;
      }
      if (unsupported) {
        return capability?.method === "unavailable" && inertRoute(row);
      }
      if (!buckets) {
        return false;
      }
      const seen = new Set(row.windows.map((w) => w.bucket));
      return (
        (!row.windows.length && !account.service && withheld && !row.healthy) ||
        (seen.size === row.windows.length &&
          seen.size === buckets.length &&
          buckets.every((b) => seen.has(b)) &&
          (account.service
            ? row.quotaScope === account.bucket
            : row.windows.every((w) => w.shared === account.shared)))
      );
    });
  });
};
