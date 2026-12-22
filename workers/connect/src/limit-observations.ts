// Keep only the fact of a refusal and its timing, never a URL, header or response.
// A new connection or a restart starts with no evidence.
import { randomUUID } from "node:crypto";

import type { AccountRecord } from "./accounts.ts";

type Connection = Pick<
  AccountRecord,
  | "account"
  | "account_id"
  | "connected_at"
  | "service"
  | "key_revision"
  | "secret"
  | "grant_generation"
>;

interface Refusal {
  readonly refused_at: number;
  readonly retry_at?: number;
}

interface Observation {
  readonly scope?: string | undefined;
  readonly refusal?: Refusal | undefined;
}

const SECOND = 1000;
const DAY = 86_400_000;
// Ignore stale dates and delays beyond a monthly quota window. The refusal still happened.
const MAX_RETRY = 31 * DAY;
const MAX_ENTRIES = 1024;
const HTTP_DATE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/u;

// RFC 9110 allows delay-seconds or an HTTP date. Reject dates that Date.parse normalizes.
export const retryTime = (raw: string | undefined, now: number) => {
  const value = raw?.trim();
  if (value === undefined || value === "") {
    return;
  }
  if (/^\d{1,9}$/u.test(value)) {
    const delay = Number(value) * SECOND;
    return delay > 0 && delay <= MAX_RETRY ? now + delay : undefined;
  }
  if (!HTTP_DATE.test(value)) {
    return;
  }
  const time = Date.parse(value);
  return time > now &&
    time <= now + MAX_RETRY &&
    new Date(time).toUTCString() === value
    ? time
    : undefined;
};

const keyOf = (record: Connection, service: string, version?: string) =>
  JSON.stringify([
    record.service,
    service,
    record.account_id ?? [record.account, record.connected_at],
    record.key_revision,
    record.grant_generation,
    version,
  ]);

const remember = <A>(items: Map<string, A>, key: string, value: A) => {
  items.delete(key);
  items.set(key, value);
  if (items.size > MAX_ENTRIES) {
    const first = items.keys().next();
    if (first.done !== true) {
      items.delete(first.value);
    }
  }
};

export const observations = () => {
  const entries = new Map<string, Observation>();
  // Replacing a value in the store does not change the account's key_revision.
  // Pin each request before reading the key. Keep the version off stored records
  // and never send the reference or version to a worker.
  const versions = new Map<string, string>();
  const started = new WeakMap<Connection, string>();
  const begin = <A extends Connection>(record: A): A => {
    const { secret } = record;
    if (secret === undefined) {
      return record;
    }
    const version = versions.get(secret) ?? randomUUID();
    remember(versions, secret, version);
    const attempt = { ...record };
    started.set(attempt, version);
    return attempt;
  };
  const forget = (reference: string) => versions.delete(reference);
  const keyFor = (record: Connection, service: string) => {
    const version =
      record.secret === undefined ? undefined : versions.get(record.secret);
    return keyOf(record, service, version);
  };
  const read = (
    record: Connection,
    service: string,
    now: number
  ): Observation | undefined => {
    if (record.secret !== undefined && !versions.has(record.secret)) {
      return;
    }
    const key = keyFor(record, service);
    const found = entries.get(key);
    if (found === undefined) {
      return;
    }
    const { refusal } = found;
    if (
      refusal !== undefined &&
      (refusal.retry_at ?? refusal.refused_at + DAY) <= now
    ) {
      if (found.scope === undefined) {
        entries.delete(key);
        return;
      }
      const updated = { scope: found.scope };
      remember(entries, key, updated);
      return updated;
    }
    return found;
  };
  const success = (
    key: string,
    previous: Observation | undefined,
    report: boolean
  ) => {
    // A different method can still be blocked until its advertised retry time.
    // A slow worker processing an older answer must not overwrite the next one.
    const scope = report ? randomUUID() : previous?.scope;
    const refusal =
      previous?.refusal?.retry_at === undefined ? undefined : previous.refusal;
    if (scope === undefined && refusal === undefined) {
      entries.delete(key);
    } else {
      remember(entries, key, { scope, refusal });
    }
    return report ? scope : undefined;
  };
  const recordAnswer = (
    record: Connection,
    service: string,
    response: {
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
    },
    now: number,
    report: boolean
  ): string | undefined => {
    if (record.secret !== undefined) {
      const version = started.get(record);
      if (version === undefined || versions.get(record.secret) !== version) {
        return;
      }
    }
    const ok = response.status >= 200 && response.status < 300;
    if (response.status === 402) {
      // A payment refusal can invalidate the last balance, but it gives no count.
      const key = keyFor(record, service);
      const refusal = entries.get(key)?.refusal;
      if (refusal === undefined) {
        entries.delete(key);
      } else {
        remember(entries, key, { refusal });
      }
      return;
    }
    if (!ok && response.status !== 429) {
      return;
    }
    const key = keyFor(record, service);
    const previous = read(record, service, now);
    if (ok) {
      return success(key, previous, report);
    }
    const retry = retryTime(response.headers["retry-after"], now);
    // A newer explicit retry supersedes the previous one. Missing data cannot shorten it.
    const until = retry ?? previous?.refusal?.retry_at;
    const refusal =
      until === undefined
        ? { refused_at: now }
        : { refused_at: now, retry_at: until };
    remember(entries, key, { ...previous, refusal });
    return undefined;
  };
  return { begin, forget, read, recordAnswer };
};
