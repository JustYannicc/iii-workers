import { Schema } from "effect";
import { defineWatch } from "iii-effect-adapters/watch-contract";
import { takesOnly } from "person-approval/line";

import { SlotQuery } from "./orders.ts";
import { onePlace, optional, SlotId, SwissTime } from "./shapes.ts";

const watched = Schema.Struct({
  ...SlotQuery.fields,
  days: optional(
    Schema.Int.check(Schema.isBetween({ maximum: 14, minimum: 1 })),
    "How many days from the first day, defaulting to 3."
  ),
}).check(onePlace);

export type WatchedSlots = typeof watched.Type;

const time = SwissTime.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?$/u)
);

export const slotState = Schema.Struct({
  ended: Schema.Boolean,
  slots: Schema.Array(
    Schema.Struct({
      end: time,
      id: SlotId.check(Schema.isPattern(/^\d[\d_]{0,127}$/u)),
      start: time,
    })
  ).check(Schema.isMaxLength(512)),
});
export type SlotState = typeof slotState.Type;

export const slotWatch = defineWatch({
  called: "a range of Migros delivery slots",
  doneWhen: "past the last day in Switzerland",
  kinds:
    "slot_opened (one or more newly listed slots), and at the end range_ended",
  prefix: "migros::slot",
  readWith: "migros::slot::list",
  snapshot: slotState,
  takesOnly,
  thing: watched,
});

export const {
  onEvent: slotEvent,
  unwatch: unwatchSlots,
  watch: watchSlots,
  watchLook: lookAtSlots,
  watchStatus: slotWatchStatus,
} = slotWatch;
