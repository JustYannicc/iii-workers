// The person hears of every key that got onto the list: one that appears unnoticed is the way in
// nobody would look for. Not told is remembered in the list and tried again.
import { Effect } from "effect";
import {
  deviceTakesNotices,
  noticeToDevice,
} from "iii-effect-adapters/device-notice";

import { fingerprint } from "./key-list.ts";
import type { KeyList } from "./key-list.ts";

/** Tell the person of each device they weren't told of yet. */
export const tellOfDevices = (list: Pick<KeyList, "told" | "untold">) =>
  Effect.gen(function* tellOfNewDevices() {
    const untold = yield* Effect.try(list.untold);
    if (untold.length === 0 || !(yield* deviceTakesNotices)) {
      return;
    }
    for (const { key, let_in_at, nr, reads, says } of untold) {
      const print = fingerprint(key);
      const told = yield* noticeToDevice({
        body: `"${says}" has a key ${reads === 1 ? "to read your captures" : "to put captures in"} now (${print}). If that wasn't you, take device ${nr} off.`,
        deliveryId: `capture-key-${nr}-${print}-${let_in_at}`,
        title: "A device can use Capture",
        urgency: "normal",
      });
      if (told) {
        yield* Effect.try(() => {
          list.told(nr, Date.now());
        });
      }
    }
  }).pipe(
    Effect.catch(() =>
      Effect.logWarning("The person wasn't told of a new device yet.")
    )
  );
