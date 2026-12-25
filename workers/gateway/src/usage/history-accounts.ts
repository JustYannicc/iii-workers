import { Buffer } from "node:buffer";
import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { emailOf, labelOf } from "../accounts.ts";
import type { RawEntry } from "../accounts.ts";
import { withoutEmails } from "../fields.ts";
import type {
  UsageAccountPage,
  UsageAccountSeries,
} from "../history-contract.ts";
import type { Instance } from "../settings.ts";
import type { HistoryKey } from "./history-ids.ts";
import { digest, historyAccountId, importedAccountId } from "./history-ids.ts";
import { iso, readAccountPairs, readDaily } from "./history-queries.ts";
import type { Interval } from "./history-queries.ts";
import { historyFailure } from "./manager-history.ts";
import type { Prices } from "./prices.ts";
import { bucketGroups } from "./summary-buckets.ts";

const ACCOUNT_PAGE = 50;
const parseCursor = Schema.decodeUnknownSync(
  Schema.Tuple([Schema.String, Schema.String, Schema.String])
);

const accountCursor = (value: string | undefined, key: string) => {
  if (value === undefined) {
    return null;
  }
  try {
    if (value.length <= 1024) {
      const [scope, lab, account] = parseCursor(
        JSON.parse(Buffer.from(value, "base64url").toString("utf-8"))
      );
      if (scope === key) {
        return [lab, account] as const;
      }
    }
  } catch {
    // Every invalid cursor gets the same reply.
  }
  throw historyFailure("The account history cursor does not match this range.");
};

export const readAccountPage = (
  db: DatabaseSync,
  source: string,
  range: Interval,
  coverage: readonly Interval[],
  prices: Prices | undefined,
  timeZone: string,
  cursor: string | undefined
): UsageAccountPage => {
  const key = digest(source, range.from, range.to, timeZone);
  const after = accountCursor(cursor, key);
  const keys = readAccountPairs(
    db,
    source,
    range,
    timeZone,
    after,
    ACCOUNT_PAGE + 1
  );
  const last = keys[Math.min(ACCOUNT_PAGE, keys.length) - 1];
  const asOf = Math.max(0, ...coverage.map((span) => span.to));
  if (last === undefined) {
    return {
      timezone: timeZone,
      groups: [],
      next: null,
      asOf: asOf === 0 ? null : iso(Math.min(range.to, asOf)),
    };
  }
  const rows = readDaily(db, source, range, timeZone, {
    after,
    through: [last.lab, last.account],
  });
  return {
    timezone: timeZone,
    groups: bucketGroups(
      rows,
      range,
      coverage,
      prices,
      timeZone,
      "account"
    ).map(({ lab, dimension, buckets }) => ({
      key: { provider: lab || null, account: dimension || null },
      buckets,
    })),
    asOf: asOf === 0 ? null : iso(Math.min(range.to, asOf)),
    next:
      keys.length > ACCOUNT_PAGE
        ? Buffer.from(JSON.stringify([key, last.lab, last.account])).toString(
            "base64url"
          )
        : null,
  };
};

export const nameAccounts = (
  instance: Instance,
  entries: readonly RawEntry[],
  key: HistoryKey,
  page: UsageAccountPage,
  includeEmail: boolean
): UsageAccountPage => {
  const current = new Map<string, RawEntry>();
  for (const entry of entries) {
    current.set(historyAccountId(key, entry.auth_index), entry);
    const email = emailOf(entry);
    if (email !== undefined) {
      current.set(importedAccountId(key, email), entry);
    }
  }
  const display = (
    id: string | null
  ): UsageAccountSeries["accountDisplay"] & object => {
    if (id === null) {
      return { kind: "no-account-recorded" };
    }
    if (id.startsWith("unknown:")) {
      return { kind: "unknown" };
    }
    const account = current.get(id);
    if (account === undefined) {
      return id.startsWith("import:")
        ? { kind: "imported-only" }
        : {
            kind: "former",
            label: withoutEmails(instance.labels[id] ?? id.slice(0, 6)),
          };
    }
    const email = includeEmail ? emailOf(account) : undefined;
    const identity = {
      kind: "current" as const,
      label: labelOf(instance, account),
    };
    return email === undefined
      ? identity
      : { ...identity, email, index: account.auth_index };
  };
  return {
    ...page,
    groups: page.groups.map((group) => ({
      ...group,
      accountDisplay: display(group.key.account),
    })),
  };
};
