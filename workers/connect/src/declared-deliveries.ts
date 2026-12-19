// The deliveries a person allowed for an id before it was declared: handed to the declaration
// when they already are its copy, or standing in the entry's way, never deleted.
import { Effect, Option } from "effect";

import { copies, nameFor, sameReaders } from "./declared-copy-records.ts";
import { perAccountCopy } from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { overlap, patternOf } from "./declared-names.ts";
import { deliveries } from "./deliver.ts";
import type { AllowedDelivery } from "./deliver.ts";
import { deliveryKey } from "./delivery-rules.ts";
import { holdsOurs } from "./delivery-secrets.ts";

/**
 * What the deliveries a person allowed before an entry was declared come to: those of its own id
 * that are already its copy (the same name, the same reader, and still what connect wrote) are
 * handed over, and anything else refuses the entry, never deleting a thing: a delivery of its id
 * kept elsewhere or for someone else (delivery_elsewhere), or another service's delivery under a
 * name its copy could be (name_delivered).
 */
export const deliveriesFor = Effect.fn("connect.declared.deliveriesFor")(
  function* deliveriesFor(id: string, handover: Handover | undefined) {
    const handed: AllowedDelivery[] = [];
    const pattern =
      handover === undefined ? undefined : patternOf(handover.secret);
    for (const delivery of yield* deliveries.list) {
      if (delivery.service !== id) {
        if (
          pattern !== undefined &&
          overlap(pattern, { literal: delivery.secret })
        ) {
          return { reason: "name_delivered" as const };
        }
        continue;
      }
      const same =
        handover !== undefined &&
        delivery.secret === nameFor(handover, delivery.account) &&
        sameReaders([delivery.worker], handover.readers) &&
        Option.isSome(yield* holdsOurs(delivery));
      if (!same) {
        return { reason: "delivery_elsewhere" as const };
      }
      handed.push(delivery);
    }
    return { handed };
  }
);

/** The deliveries handed over: each becomes the entry's copy as it stands, and nothing is written. */
export const takeOverDeliveries = Effect.fn("connect.declared.takeOver")(
  function* takeOverDeliveries(
    id: string,
    handover: Handover,
    handed: readonly AllowedDelivery[]
  ) {
    for (const delivery of handed) {
      const key = deliveryKey(id, delivery.account, perAccountCopy(handover));
      yield* copies.set(key, {
        account: delivery.account,
        at: delivery.confirmed_at,
        key,
        readers: [...handover.readers],
        secret: delivery.secret,
        service: id,
        written: delivery.written,
      });
      yield* deliveries.remove(delivery.key);
      yield* Effect.logInfo(`delivery handed to the declaration: ${id}`);
    }
  }
);
