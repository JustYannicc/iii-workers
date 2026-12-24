// The latest a service said of each of an account's limits, and its last refusal: numbers and
// times, never a URL, header or response. A new connection or a restart starts with no evidence.
import { randomUUID } from "node:crypto";

import type { AccountRecord } from "./accounts.ts";
import type { LimitReading } from "./contracts.ts";
import type { Said } from "./limit-readings.ts";
import { joined, shareLeft, stillTrue } from "./limit-share.ts";

type Reading = typeof LimitReading.Type;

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

interface Kept {
  readonly from: string;
  readonly reading: Reading;
}

interface Stored {
  /** The latest of each limit, by where it was said and its name. */
  readonly kept: readonly Kept[];
  readonly refusal?: Refusal | undefined;
}

interface Observation {
  /** The latest of each limit, what two answers said of one of them put together. */
  readonly readings: readonly Reading[];
  readonly refusal?: Refusal | undefined;
}

interface Answer {
  readonly headers: Readonly<Record<string, string>>;
  readonly status: number;
}

const SECOND = 1000;
const DAY = 86_400_000;
// Ignore stale dates and delays beyond a monthly quota window. The refusal still happened.
const MAX_RETRY = 31 * DAY;
const MAX_ENTRIES = 1024;
/** The most limits kept of one account at one service. */
const MAX_READINGS = 16;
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

/** One reading for each limit, by its name: two places that say different halves of it are one. */
const together = (kept: readonly Kept[]): readonly Reading[] => {
  const found = new Map<string, Reading>();
  for (const { reading } of kept) {
    const other = found.get(reading.name);
    found.set(
      reading.name,
      other === undefined ? reading : (joined(other, reading) ?? other)
    );
  }
  return [...found.values()];
};

/** Which of two readings under one name stands: the scarcer, where they may be of different limits. */
const standing = (given: Reading, before: Reading, now: number): Reading =>
  given.counts === "one_kind" &&
  (before.resets_at ?? 0) > now &&
  (shareLeft(before, now) ?? 1) < (shareLeft(given, now) ?? 1)
    ? before
    : given;

export const observations = () => {
  const entries = new Map<string, Stored>();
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
  const keep = (key: string, stored: Stored): Stored | undefined => {
    if (stored.kept.length === 0 && stored.refusal === undefined) {
      entries.delete(key);
      return undefined;
    }
    remember(entries, key, stored);
    return stored;
  };
  const stored = (
    record: Connection,
    service: string,
    now: number
  ): Stored | undefined => {
    if (record.secret !== undefined && !versions.has(record.secret)) {
      return;
    }
    const key = keyFor(record, service);
    const found = entries.get(key);
    if (found === undefined) {
      return;
    }
    const kept = found.kept.flatMap(({ from, reading }) => {
      const still = stillTrue(reading, now);
      return still === undefined ? [] : [{ from, reading: still }];
    });
    const { refusal } = found;
    const over =
      refusal !== undefined &&
      (refusal.retry_at ?? refusal.refused_at + DAY) <= now;
    return keep(key, { kept, refusal: over ? undefined : refusal });
  };
  const read = (
    record: Connection,
    service: string,
    now: number
  ): Observation | undefined => {
    const found = stored(record, service, now);
    return found === undefined
      ? undefined
      : { readings: together(found.kept), refusal: found.refusal };
  };
  /** Whether the request began with the key the account still has. */
  const isCurrent = (record: Connection): boolean => {
    if (record.secret === undefined) {
      return true;
    }
    const version = started.get(record);
    return version !== undefined && versions.get(record.secret) === version;
  };
  /**
   * Keeps what an answer said is left. A figure of a body replaces, or ends, what the same place
   * said before; a header replaces what the headers said of the same limit.
   */
  const recordReadings = (
    record: Connection,
    service: string,
    said: readonly Said[],
    now: number
  ): void => {
    if (said.length === 0 || !isCurrent(record)) {
      return;
    }
    const before = stored(record, service, now);
    const last = before?.kept ?? [];
    const given = said.flatMap(({ from, readings }) =>
      readings.map((reading) => {
        const same = last.find(
          (each) => each.from === from && each.reading.name === reading.name
        );
        return {
          from,
          reading:
            same === undefined ? reading : standing(reading, same.reading, now),
        };
      })
    );
    const others = last.filter(
      ({ from, reading }) =>
        !said.some(
          (each) => each.from === from && each.readings.length === 0
        ) &&
        !given.some(
          (each) => each.from === from && each.reading.name === reading.name
        )
    );
    keep(keyFor(record, service), {
      kept: [...given, ...others].slice(0, MAX_READINGS),
      refusal: before?.refusal,
    });
  };
  /** Keeps a refusal, and what an answer's status takes back. */
  const recordAnswer = (
    record: Connection,
    service: string,
    response: Answer,
    now: number
  ): void => {
    if (!isCurrent(record)) {
      return;
    }
    const key = keyFor(record, service);
    const before = stored(record, service, now);
    const kept = before?.kept ?? [];
    if (response.status === 429) {
      const retry = retryTime(response.headers["retry-after"], now);
      // A newer explicit retry supersedes the previous one. Missing data cannot shorten it.
      const until = retry ?? before?.refusal?.retry_at;
      keep(key, {
        kept,
        refusal:
          until === undefined
            ? { refused_at: now }
            : { refused_at: now, retry_at: until },
      });
      return;
    }
    // A payment refusal can invalidate the last balance, but it gives no count.
    if (response.status === 402) {
      keep(key, { kept: [], refusal: before?.refusal });
      return;
    }
    // A different method can still be blocked until its advertised retry time.
    if (
      response.status >= 200 &&
      response.status < 300 &&
      before?.refusal !== undefined &&
      before.refusal.retry_at === undefined
    ) {
      keep(key, { kept, refusal: undefined });
    }
  };
  return { begin, forget, read, recordAnswer, recordReadings };
};
