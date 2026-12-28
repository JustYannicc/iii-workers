// The deliveries a person allowed for an id before it was declared: handed to the declaration
// when they already are its copy, or standing in the entry's way, never deleted. A delivery whose
// account is gone, or was made again since the person allowed it, is neither: its allow died with
// the account, and deliverAll takes it back.
import { Effect, Option } from "effect";

import {
  followedAccount,
  services,
  storedAccount,
  suiteOf,
} from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { copies, grantOf, leftOf, sameName } from "./declared-copy-records.ts";
import type { Copy } from "./declared-copy-records.ts";
import { perAccountCopy } from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { overlap, patternOf } from "./declared-names.ts";
import { nameFor, nameToWrite } from "./declared-places.ts";
import { allowAlive } from "./deliver.ts";
import {
  asHeld,
  deliveries,
  forgetDelivery,
  passOn,
  valuesOf,
} from "./delivery-records.ts";
import type { AllowedDelivery } from "./delivery-records.ts";
import { deliveryKey } from "./delivery-rules.ts";

/**
 * Whether what a person allowed covers everything the declared copy grants: the account the copy
 * is for, the very name, and no reader the person did not allow.
 */
const covers = Effect.fn("connect.declared.covers")(function* covers(
  service: Service,
  handover: Handover,
  delivery: AllowedDelivery
) {
  const forAccount =
    perAccountCopy(handover) ||
    (yield* followedAccount(suiteOf(service), handover.account)) ===
      delivery.account;
  return (
    forAccount &&
    delivery.secret === (yield* nameFor(service, handover, delivery.account)) &&
    handover.readers.every((reader) => reader === delivery.worker)
  );
});

/**
 * Whether this delivery was handed over already (its removal failed): its copy record is there for
 * the same account, under the delivery's very name, compared exactly as the secrets worker keys a
 * name, and written at or after the person's Allow. A record for another account, under another
 * spelling of the name, or older than the Allow, is no hand-over of this delivery.
 */
const copiedAlready = Effect.fn("connect.declared.copiedAlready")(
  function* copiedAlready(delivery: AllowedDelivery, handover: Handover) {
    const copy = yield* copies.get(
      deliveryKey(delivery.service, delivery.account, perAccountCopy(handover))
    );
    return (
      Option.isSome(copy) &&
      copy.value.account === delivery.account &&
      copy.value.secret === delivery.secret &&
      copy.value.at >= delivery.confirmed_at
    );
  }
);

/**
 * What the deliveries a person allowed before an entry was declared come to: those of its own id
 * that are already its copy (the account, the name and the readers all within what the person
 * allowed, and still what connect wrote) are handed over, and anything else refuses the entry,
 * never deleting a thing: a delivery of its id kept elsewhere or for someone else
 * (delivery_elsewhere), or another service's delivery under a name its copy could be
 * (name_delivered). One whose allow died with its account is passed over.
 */
export const deliveriesFor = Effect.fn("connect.declared.deliveriesFor")(
  function* deliveriesFor(service: Service, handover: Handover | undefined) {
    const handed: AllowedDelivery[] = [];
    // Already handed over: its copy's record is under that very name (the delivery's removal
    // failed). Only its record goes; the copy is the copy's own rules', whatever it holds now.
    const done: AllowedDelivery[] = [];
    const pattern =
      handover === undefined ? undefined : patternOf(handover.secret);
    for (const delivery of yield* deliveries.list) {
      if (delivery.service !== service.id) {
        if (
          pattern !== undefined &&
          valuesOf(delivery).some(({ secret }) =>
            overlap(pattern, patternOf(secret))
          )
        ) {
          return { reason: "name_delivered" as const };
        }
        continue;
      }
      if (
        handover !== undefined &&
        (yield* copiedAlready(delivery, handover))
      ) {
        done.push(delivery);
        continue;
      }
      if (!(yield* allowAlive(delivery))) {
        continue;
      }
      const same =
        handover !== undefined &&
        (yield* covers(service, handover, delivery)) &&
        Option.isSome(yield* asHeld(delivery));
      if (!same) {
        return { reason: "delivery_elsewhere" as const };
      }
      handed.push(delivery);
    }
    return { done, handed };
  }
);

/**
 * What the person allowed, kept on that one copy: the account the Allow page saw (its account_id),
 * the credential it held then, the name and the reader. Never the account's own mark, so no other
 * copy of the suite follows from it. None for a delivery allowed before connect recorded the
 * account_id and the credential (it is handed over, kept as it is and not renewed, until a sign-in
 * on the page), or whose account or credential is no longer that one.
 */
const allowOf = Effect.fn("connect.declared.allowOf")(function* allowOf(
  delivery: AllowedDelivery
) {
  if (delivery.account_id === undefined) {
    return;
  }
  const stored = Option.getOrUndefined(
    yield* storedAccount({ account: delivery.account, service: delivery.suite })
  );
  if (stored?.account_id !== delivery.account_id) {
    return;
  }
  // Only the credential the person allowed, recorded on the Allow page: none recorded, no allow.
  if (grantOf(stored) !== delivery.grant) {
    return;
  }
  return {
    account_id: delivery.account_id,
    // The credential the person allowed, which the account still holds.
    grant: delivery.grant,
    reader: delivery.worker,
    secret: delivery.secret,
  };
});

/**
 * The hand-over's record over one already there: its leftovers and its allow, as they are. A record
 * kept under another name than the delivery's keeps that name too, as a name left behind, so it is
 * deleted once it holds what connect wrote there, never forgotten.
 */
const keptFrom = (stored: Copy, copy: Copy): Copy => {
  const moved = sameName(stored.secret, copy.secret)
    ? []
    : [{ secret: stored.secret, written: stored.written }];
  const leaving = [...leftOf(stored), ...moved].filter(
    (left) => !sameName(left.secret, copy.secret)
  );
  const withLeaving: Copy = leaving.length === 0 ? copy : { ...copy, leaving };
  const { allowed, writing } = stored;
  const withAllowed: Copy =
    allowed === undefined ? withLeaving : { ...withLeaving, allowed };
  return writing === undefined ? withAllowed : { ...withAllowed, writing };
};

/** Makes a delivery the entry's copy as it stands; nothing is written to the secret store. */
const becomesCopy = Effect.fnUntraced(function* becomesCopy(
  id: string,
  handover: Handover,
  delivery: AllowedDelivery
) {
  const key = deliveryKey(id, delivery.account, perAccountCopy(handover));
  const service = yield* services.get(id);
  if (Option.isSome(service)) {
    // It is there under its number already: from here on the account keeps that.
    yield* nameToWrite(service.value, handover, delivery.account);
  }
  const allowed = yield* allowOf(delivery);
  // Its readers as the secret grants them now, the allowed worker's: a declaration that names
  // fewer has it written again with only those at the next check.
  const kept: Copy = {
    account: delivery.account,
    at: delivery.written_at ?? delivery.confirmed_at,
    key,
    readers: [delivery.worker],
    secret: delivery.secret,
    service: id,
    written: delivery.written,
  };
  const copy: Copy =
    allowed === undefined
      ? kept
      : {
          ...kept,
          holder: { account_id: allowed.account_id, grant: allowed.grant },
        };
  // An allow is granted only with a record the hand-over makes. Over a record already there
  // (a hand-over repeated because the delivery's removal failed, or a copy kept before), that
  // record's allow and every name it remembers leaving stay exactly as they are, an allow
  // ended included: the hand-over is never what forgets a name or gives an allow back.
  const made = yield* copies.create(
    key,
    allowed === undefined ? copy : { ...copy, allowed }
  );
  if (!made) {
    yield* copies.modify(key, (stored) => Option.some(keptFrom(stored, copy)));
  }
  yield* Effect.logInfo(`delivery handed to the declaration: ${id}`);
});

/**
 * The deliveries handed over, each as it is kept now: a check may have written a newer token since
 * they were looked at.
 */
export const takeOverDeliveries = Effect.fn("connect.declared.takeOver")(
  function* takeOverDeliveries(
    id: string,
    handover: Handover,
    handed: readonly AllowedDelivery[],
    done: readonly AllowedDelivery[] = []
  ) {
    for (const delivery of done) {
      yield* forgetDelivery(delivery);
      yield* Effect.logInfo(`delivery already handed over, forgotten: ${id}`);
    }
    for (const delivery of handed) {
      yield* passOn(delivery, (kept) =>
        asHeld(kept).pipe(
          Effect.flatMap((held) =>
            becomesCopy(
              id,
              handover,
              Option.getOrElse(held, () => kept)
            )
          )
        )
      );
    }
  }
);
