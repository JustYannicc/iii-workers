import { homedir } from "node:os";
import path from "node:path";

import { Context, Redacted } from "effect";

import { SHARES_ID } from "./balance-settings.ts";
import { busyTimeoutMs } from "./usage/history-schema.ts";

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

/** How long a write waits for another process's lock on the history file, in milliseconds. */
export const HistoryBusyTimeout = Context.Reference(
  "gateway/HistoryBusyTimeout",
  { defaultValue: () => busyTimeoutMs }
);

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

/** The optional file that supplies the history client's private TLS trust root. */
export const HistoryCaFile = Context.Reference<string | undefined>(
  "gateway/HistoryCaFile",
  {
    defaultValue: () => {
      const value = process.env.GATEWAY_HISTORY_CA_FILE;
      return value === undefined || value.trim() === "" ? undefined : value;
    },
  }
);

/** The optional secrets-worker name for the history identifier key; never a setting. */
export const HistoryIdSecretName = Context.Reference<string | undefined>(
  "gateway/HistoryIdSecretName",
  {
    defaultValue: () => {
      const value = process.env.GATEWAY_HISTORY_ID_SECRET;
      return value === undefined || value.trim() === "" ? undefined : value;
    },
  }
);

export const HistoryPricesUrl = Context.Reference("gateway/HistoryPricesUrl", {
  defaultValue: () =>
    process.env.GATEWAY_PRICES_URL ?? "https://models.dev/api.json",
});
