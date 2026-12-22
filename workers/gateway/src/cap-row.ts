// One compare-and-set row per client key and time zone. The state worker
// publishes the row key, so use a separate id instead of a digest or label.
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { make } from "iii-effect-adapters/key-value-store";
import { stateSwap } from "iii-effect/state";

import type { KeyCap } from "./cap-settings.ts";
import { addTurn, Charge, Tally, unknownCharge } from "./cap-tally.ts";
import type { SavedCharge } from "./cap-tally.ts";
import { validUsageDay } from "./usage/calendar.ts";
import { digest } from "./usage/history-ids.ts";

export const CAP_SCOPE = "gateway.caps";
export const keyOf = (cap: KeyCap) =>
  digest(CAP_SCOPE, cap.sha256.toLowerCase(), cap.timeZone);
const Marker = Schema.Struct({
  id: Schema.String,
  expiresAt: Schema.Int,
  charge: Schema.optionalKey(Charge),
});
const Row = Schema.fromJsonString(
  Schema.Struct({
    day: Schema.String.check(Schema.makeFilter(validUsageDay)),
    pending: Schema.Array(Marker),
    tally: Tally,
  })
);
const decode = Schema.decodeEffect(Row);
const encode = Schema.encodeEffect(Row);
const storage = make({ scope: CAP_SCOPE });
export const unavailable = {
  code: "cap_unavailable",
  retryAfter: 10,
  status: 503,
} as const;
export const read = (key: string) =>
  Effect.gen(function* readRow() {
    const store = yield* storage;
    const expected = yield* store.get(key);
    const row = expected === undefined ? undefined : yield* decode(expected);
    // Compare creation as well as updates. A late write must never undo a newer tally.
    const save = (next: typeof Row.Type) =>
      Effect.gen(function* saveRow() {
        const value = yield* encode(next);
        const { swapped } = yield* call(stateSwap, {
          expected,
          scope: CAP_SCOPE,
          key,
          value,
        });
        if (!swapped) {
          return yield* Effect.fail(unavailable);
        }
      });
    return { row, save };
  });

export interface Reservations {
  readonly live: Set<string>;
  readonly finished: Map<string, "release" | SavedCharge>;
  nextId: string;
}

// One Gateway owns these keys. Ignore unacknowledged admissions and
// cancelled reservations. Only a marker still present can add a charge.
export const recover = (
  row: typeof Row.Type,
  { live, finished, nextId }: Reservations
) => {
  let { tally } = row;
  const pending = [];
  for (const marker of row.pending) {
    const outcome = finished.get(marker.id);
    if (live.has(marker.id)) {
      pending.push(marker);
    } else if (marker.id !== nextId && outcome !== "release") {
      tally = addTurn(tally, outcome ?? marker.charge ?? unknownCharge);
    }
  }
  return { day: row.day, pending, tally };
};

export type MarkerUpdate =
  | { save: SavedCharge }
  | { commit: SavedCharge }
  | "release";

export const updateMarker = (
  key: string,
  day: string,
  id: string,
  action: MarkerUpdate
) =>
  Effect.gen(function* update() {
    const { row, save } = yield* read(key);
    if (row?.day !== day || !row.pending.some((marker) => marker.id === id)) {
      return yield* Effect.fail(unavailable);
    }
    if (action !== "release" && "save" in action) {
      yield* save({
        ...row,
        pending: row.pending.map((marker) =>
          marker.id === id ? { ...marker, charge: action.save } : marker
        ),
      });
      return;
    }
    // Always use the final reading, even if saving it on the marker failed.
    yield* save({
      day,
      pending: row.pending.filter((marker) => marker.id !== id),
      tally:
        action === "release" ? row.tally : addTurn(row.tally, action.commit),
    });
  });
