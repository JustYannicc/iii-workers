// Tells the person, on their device, that a service's limit is nearly used up, before it is: once
// for each time it runs low, and takes that back once it is over. Nothing goes out until iii's
// notify worker has a device to hand it to.
// Limits that renew within the hour are left to the page: a message would arrive after the matter.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Schema, Semaphore } from "effect";
import {
  deviceTakesNotices,
  noticeToDevice,
} from "iii-effect-adapters/device-notice";

import { accountsOf, keyOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import type { LimitReading } from "./contracts.ts";
import { dayNamed } from "./ends.ts";
import { isLow, isUndated, renewsAt, shareLeft } from "./limit-share.ts";
import { observedLimits } from "./limits.ts";
import { noticesOver } from "./notices-over.ts";
import { collection } from "./records.ts";
import { settings } from "./settings.ts";
import { accountsIncludingSteps } from "./steps-accounts.ts";

type Reading = typeof LimitReading.Type;

const HOUR = 3_600_000;
/** As the page counts it (ui/src/limit-words.ts). */
const GIGABYTE = 1024 ** 3;
/** How far above the setting a limit has to come back before running low is news again. */
const RECOVERED = 5;

/** One time a limit ran low. */
const LowLimit = Schema.Struct({
  /** The account's own id or, from before it had one, its name; none for a limit they all share. */
  account: Schema.optionalKey(Schema.String),
  /** The app whose accounts share it, by `appOf`. */
  app: Schema.optionalKey(Schema.String),
  /** The queue's name for the notice, the same however often it is handed over. */
  delivery_id: Schema.String,
  key: Schema.String,
  /** The queue has it. */
  told: Schema.Boolean,
  /** When the limit renews, after which running low is news again. */
  until: Schema.optionalKey(Schema.Finite),
});
type Low = typeof LowLimit.Type;
const lows = collection("connect.limits-low", LowLimit);
const over = noticesOver("connect.limits-over", "a notice about a limit");

const number = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const UNITS: Record<Reading["unit"], string> = {
  aliases: "aliases",
  bytes: "storage",
  credits: "credits",
  points: "requests",
  requests: "requests",
  units: "requests",
  usd: "money",
};

const COUNTS = {
  all_accounts: ", shared by every account",
  one_kind: " for one kind of request",
} as const;

const amounts = (reading: Reading, whole: number) => {
  const left = reading.remaining ?? 0;
  return reading.unit === "bytes"
    ? `${number.format(left / GIGABYTE)} of ${number.format(whole / GIGABYTE)} GB left`
    : `${number.format(left)} of ${number.format(whole)} left`;
};

/**
 * What the person reads. `account` only where the service has several: its name is for iii alone,
 * since a locked screen shows the rest.
 */
export const lowWords = (
  reading: Reading,
  service: string,
  account: string | undefined
) => {
  const whole = reading.limit ?? reading.included ?? 0;
  const of = reading.counts === undefined ? "" : COUNTS[reading.counts];
  const what = UNITS[reading.unit];
  const renews =
    reading.resets_at === undefined
      ? ""
      : ` It renews on ${dayNamed(new Date(reading.resets_at).toISOString())}.`;
  const ends =
    reading.resets_at === undefined && reading.period_end !== undefined
      ? ` The period ends on ${dayNamed(new Date(reading.period_end).toISOString())}.`
      : "";
  return {
    body: `${amounts(reading, whole)}${of}${account === undefined ? "" : " on one of its accounts"}.${renews}${ends} In iii: Connections, Limits.`,
    title:
      reading.remaining === 0
        ? `${service} has no ${what} left`
        : `${service} is nearly out of ${what}`,
    ...(account === undefined ? undefined : { details: `Account: ${account}` }),
  };
};

/** Whether a message about it would still be of use when it arrives. */
export const lasts = (reading: Reading, now: number) => {
  const at = renewsAt(reading);
  return at === undefined ? !isUndated(reading) : at - now > HOUR;
};

/**
 * Whether the limit came back. Of a service that does not name which of its limits it says, a fuller
 * one says nothing of the low one: that is over when it renews.
 */
const hasRecovered = (reading: Reading, low: number, now: number) => {
  if (reading.counts === "one_kind") {
    return false;
  }
  const share = shareLeft(reading, now);
  return share !== undefined && share * 100 > low + RECOVERED;
};

const accountOf = (record: AccountRecord) =>
  record.account_id ?? record.account;

/** The app an account signed in through: what all its accounts share is each app's own. */
const clientOf = ({ client_id: id, client_ref: ref }: AccountRecord) =>
  id ?? ref ?? "";
const appOf = (record: AccountRecord) =>
  JSON.stringify([record.service, clientOf(record)]);

/** Ends a time of running low: its notice is on the list to take back before it is forgotten. */
const end = ({ delivery_id: id, key }: Low) =>
  over.add([id]).pipe(Effect.andThen(lows.remove(key)));

/** The person wants no warnings any more: those that stand go. */
const endAll = lows.list.pipe(
  Effect.flatMap((all) => Effect.forEach(all, end, { discard: true })),
  Effect.andThen(over.takeAllBack)
);

/** The times still running: one of an account that is gone, or of a limit that renewed, is over. */
const running = Effect.fnUntraced(function* running(
  records: readonly AccountRecord[],
  now: number
) {
  const known = new Set(records.map(accountOf));
  const apps = new Set(records.map(appOf));
  const taken = yield* over.ids;
  const kept = new Map<string, Low>();
  for (const each of yield* lows.list) {
    const renewed = each.until !== undefined && each.until <= now;
    const isGone =
      (each.account !== undefined && !known.has(each.account)) ||
      (each.app !== undefined && !apps.has(each.app));
    // A restart may have come between the two steps of ending one.
    if (renewed || isGone || taken.has(each.delivery_id)) {
      yield* end(each);
    } else {
      kept.set(each.key, each);
    }
  }
  return kept;
});

/** Hands the notice over, written down before and after: whether the queue has it. */
const tell = Effect.fnUntraced(function* tell(
  low: Low,
  words: ReturnType<typeof lowWords>
) {
  // Written down first: after a restart in between, the queue is asked under the same id.
  yield* lows.set(low.key, low);
  const taken = yield* noticeToDevice({
    ...words,
    deliveryId: low.delivery_id,
    urgency: "normal",
  });
  if (taken) {
    yield* lows.set(low.key, { ...low, told: true });
  }
  return taken;
});

type Seen = Effect.Success<typeof observedLimits>[number];

/** A limit as last read, and whose it is: nobody's by name where all accounts share it. */
interface Known {
  readonly key: string;
  readonly reading: Reading;
  readonly record: AccountRecord;
  readonly service: string;
  readonly shared: boolean;
}

/** Every limit once: of one that an app's accounts share, what was read last through any of them. */
const eachOnce = (seen: readonly Seen[]): readonly Known[] => {
  const found = new Map<string, Known>();
  for (const { observation, record, service } of seen) {
    for (const reading of observation.readings) {
      const shared = reading.counts === "all_accounts";
      const key = JSON.stringify([
        shared ? ["app", clientOf(record)] : accountOf(record),
        service,
        reading.name,
      ]);
      const other = found.get(key);
      if (
        other === undefined ||
        other.reading.observed_at < reading.observed_at
      ) {
        found.set(key, { key, reading, record, service, shared });
      }
    }
  }
  return [...found.values()];
};

// Two looks at once (the schedule's and a check a person asked for) would each send a message.
const looks = Semaphore.makeUnsafe(1);

/** Looks at every limit last read, and tells of each that newly ran low. `nameOf` names a service. */
export const tellLowLimits = Effect.fnUntraced(
  function* tellLowLimits(nameOf: (service: string) => string) {
    const { limit_warning_percent: low, tell_person: wanted } =
      yield* settings.get;
    if (!wanted) {
      yield* endAll;
      return 0;
    }
    if (!(yield* deviceTakesNotices)) {
      return 0;
    }
    const now = yield* Clock.currentTimeMillis;
    const records = yield* accountsOf();
    const kept = yield* running(records, now);
    const names = new Map(
      (yield* accountsIncludingSteps()).map((row) => [
        keyOf(row.service, row.account),
        row.display_name,
      ])
    );
    let told = 0;
    for (const each of eachOnce(yield* observedLimits)) {
      const { key, reading, record, service, shared } = each;
      const before = kept.get(key);
      if (hasRecovered(reading, low, now)) {
        yield* before === undefined ? Effect.void : end(before);
      } else if (
        before?.told !== true &&
        isLow(reading, low, now) &&
        lasts(reading, now)
      ) {
        const several =
          !shared &&
          records.filter((other) => other.service === record.service).length >
            1;
        const name =
          names.get(keyOf(record.service, record.account)) ?? record.account;
        const until = renewsAt(reading);
        const taken = yield* tell(
          {
            delivery_id: before?.delivery_id ?? `limit-${randomUUID()}`,
            key,
            told: false,
            ...(shared
              ? { app: appOf(record) }
              : { account: accountOf(record) }),
            ...(until === undefined ? undefined : { until }),
          },
          lowWords(reading, nameOf(service), several ? name : undefined)
        );
        // A queue in trouble is asked once a look: each wait would hold the round up.
        if (!taken) {
          return told;
        }
        told += 1;
      }
    }
    // Last, so that no new warning waits for it.
    yield* over.takeAllBack;
    return told;
  },
  Semaphore.withPermits(looks, 1)
);
