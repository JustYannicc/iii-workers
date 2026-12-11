// What every read shares: the wide event's fields, the date check, JSON columns read back with
// their schema, and how a provider ranks in the priority setting.
import { Effect, Option, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import { MAX_DAYS, RecordsRefused } from "./contracts.ts";
import type { Settings } from "./settings.ts";
import { sources } from "./store.ts";
import { unavailable } from "./write.ts";

export const note = (fields: Record<string, string | number | boolean>) =>
  Effect.gen(function* noteRun() {
    const log = yield* EvlogLogger;
    log.set({ health: fields });
  });

const DAY_MS = 86_400_000;

/** A range of days in order and no longer than MAX_DAYS, so one answer stays bounded. */
export const inOrder = (from: string, to: string) => {
  if (from > to) {
    return Effect.fail(
      new RecordsRefused({ reason: `from (${from}) is after to (${to})` })
    );
  }
  const days =
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS +
    1;
  return days > MAX_DAYS
    ? Effect.fail(
        new RecordsRefused({
          reason: `${days} days asked; one call reads at most ${MAX_DAYS}, so read a longer history in parts`,
        })
      )
    : Effect.void;
};

/** A JSON column read back with its schema; what does not decode is the fallback. */
export const parseJson = <
  S extends Schema.Top & { readonly DecodingServices: never },
  F,
>(
  schema: S,
  text: string | null,
  fallback: F
): S["Type"] | F =>
  text === null
    ? fallback
    : Option.getOrElse(
        Schema.decodeUnknownOption(Schema.fromJsonString(schema))(text),
        () => fallback
      );

/** How a provider ranks for a kind or group in the priority setting: lower wins. */
export const rankOf = (priority: Settings["priority"], group: string) => {
  const order = priority[group] ?? priority.default ?? [];
  return (provider: string) => {
    const at = order.indexOf(provider);
    return at === -1 ? order.length : at;
  };
};

export const providerOf = Effect.gen(function* providerOf() {
  const rows = yield* sources().pipe(Effect.mapError(unavailable));
  const byId = new Map(rows.map((row) => [row.id, row.provider]));
  return (source: number) => byId.get(source) ?? "";
});

/** A record's own numbers by their own names, as stored in a JSON column. */
export const Numbers = Schema.Record(Schema.String, Schema.Finite);

/** An answer being put together: its fields writable, so an optional one is set only when present. */
export type Building<T> = { -readonly [K in keyof T]: T[K] };
