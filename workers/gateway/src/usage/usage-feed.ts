// A door's usage queue supplies account names for turns already counted here.
import { Clock, Effect, Layer, Option, Schema } from "effect";

import { AllowedDestinations, socketsOf } from "../destinations.ts";
import { connect, USAGE_PAGE_SIZE } from "../management.ts";
import { settings } from "../settings.ts";
import { validUsageDay } from "./calendar.ts";
import { resolveHistoryIdKey } from "./history-id-key.ts";
import { historyAccountId, historyName } from "./history-ids.ts";
import { HistoryStore } from "./history-store.ts";
import { historySource } from "./history-sync.ts";
import type { UsageReading } from "./own-history.ts";

const timestamp =
  /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/u;
const identifier = Schema.NonEmptyString.check(
  Schema.isTrimmed(),
  Schema.isMaxLength(512)
);
const reading = Schema.Struct({
  at: Schema.String.check(
    Schema.isPattern(timestamp),
    Schema.makeFilter(
      (value) =>
        validUsageDay(value.slice(0, 10)) && Number.isFinite(Date.parse(value))
    )
  ),
  account: identifier,
  model: identifier,
  input: Schema.Natural,
  output: Schema.Natural,
});
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(reading).check(Schema.isMaxLength(USAGE_PAGE_SIZE))
  ),
  { onExcessProperty: "error" }
);

interface Pending extends UsageReading {
  readonly expires: number;
}

interface Reader {
  next: number;
  warned: boolean;
  source: string;
  pending: Pending[];
}

const warn = (reader: Reader) =>
  Effect.gen(function* warnOnce() {
    if (!reader.warned) {
      reader.warned = true;
      yield* Effect.logWarning(
        "The gateway could not read or apply a usage feed. It will try again."
      );
    }
  });

const poll = (
  store: typeof HistoryStore.Service,
  reader: Reader,
  name: string,
  now: number
) =>
  Effect.gen(function* readFeed() {
    const { source } = reader;
    const key = yield* resolveHistoryIdKey();
    const { usageQueue } = yield* connect(name);
    if (!usageQueue || !store.live.current?.(source)) {
      return;
    }
    const { status, text } = yield* usageQueue.pipe(
      Effect.withTracerEnabled(false)
    );
    if (status === 403 || status === 404) {
      reader.next = now + 600_000;
      return;
    }
    if (status !== 200) {
      return yield* warn(reader);
    }
    const records = decode(text);
    if (Option.isNone(records)) {
      reader.next = Infinity;
      reader.pending = [];
      return yield* Effect.logWarning(
        "The gateway stopped reading an unexpected usage feed until restart."
      );
    }
    for (const record of records.value) {
      reader.pending.push({
        expires: now + 60_000,
        at: Date.parse(record.at),
        account: historyAccountId(key, record.account),
        model: historyName(key, record.model),
        input: record.input,
        output: record.output,
      });
    }
    // A full page can split two otherwise indistinguishable records. Let
    // this page compete with the preceding one, then wait one read for its own matches.
    const ready =
      reader.pending.length -
      (records.value.length === USAGE_PAGE_SIZE ? USAGE_PAGE_SIZE : 0);
    if (ready > 0) {
      const waiting = yield* store.withKey(key)(
        "attributeUsage",
        source,
        reader.pending,
        ready
      );
      const keep = new Set(waiting);
      reader.pending = reader.pending.filter((_, index) => keep.has(index));
    }
    reader.warned = false;
  });

// One scoped reader, including across changes to the first instance. A stopped
// door stays stopped even if its history URL changes or it is configured again.
export const usageFeed = Effect.gen(function* makeUsageFeed() {
  const store = yield* HistoryStore;
  const allowed = yield* AllowedDestinations;
  const readers = new Map<string, Reader>();
  return Effect.gen(function* tick() {
    const now = yield* Clock.currentTimeMillis;
    for (const reader of readers.values()) {
      reader.pending = reader.pending.filter(({ expires }) => expires > now);
    }
    const [instance] = (yield* settings.get).instances;
    if (
      !instance?.history ||
      socketsOf(allowed, instance.name).management?.socket === undefined
    ) {
      return;
    }
    const { name, history } = instance;
    const source = historySource(name, history.url);
    const reader = readers.get(name) ?? {
      next: 0,
      warned: false,
      pending: [],
      source,
    };
    if (now < reader.next || !store.live.current?.(source)) {
      return;
    }
    if (reader.source !== source) {
      reader.source = source;
      reader.pending = [];
    }
    readers.set(name, reader);
    reader.next = now + 15_000;
    yield* poll(store, reader, name, now).pipe(
      Effect.catch(() => warn(reader))
    );
  });
});

export const usageFeedLayer = Layer.effectDiscard(
  Effect.gen(function* startUsageFeed() {
    const tick = yield* usageFeed;
    yield* Effect.forever(
      Effect.sleep("15 seconds").pipe(Effect.andThen(tick))
    ).pipe(Effect.forkScoped);
  })
);
