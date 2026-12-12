import { homedir } from "node:os";
import path from "node:path";

import { Context, Redacted } from "effect";

import { SHARES_ID } from "./balance-settings.ts";

export const HistoryFile = Context.Reference("gateway/HistoryFile", {
  defaultValue: () => {
    const directory = process.env.GATEWAY_DATA_DIR;
    return path.join(
      directory === undefined || directory === ""
        ? path.join(homedir(), ".local", "share", "iii-workers", "gateway")
        : directory,
      "history.sqlite"
    );
  },
});

export const BalanceRules = Context.Reference<ReadonlySet<string>>(
  "gateway/BalanceRules",
  {
    defaultValue: () =>
      new Set([
        SHARES_ID,
        ...(process.env.GATEWAY_BALANCE_RULES ?? "")
          .split(",")
          .map((rule) => rule.trim())
          .filter(Boolean),
      ]),
  }
);

/** Installation key for history identifiers. Independent of the Manager Plus admin key. */
export const HistoryIdKey = Context.Reference<
  Redacted.Redacted<Buffer> | undefined
>("gateway/HistoryIdKey", {
  defaultValue: () => {
    const value = process.env.GATEWAY_HISTORY_ID_KEY ?? "";
    return /^[0-9a-f]{64}$/iu.test(value)
      ? Redacted.make(Buffer.from(value, "hex"))
      : undefined;
  },
});

export const HistoryPricesUrl = Context.Reference("gateway/HistoryPricesUrl", {
  defaultValue: () =>
    process.env.GATEWAY_PRICES_URL ?? "https://models.dev/api.json",
});
