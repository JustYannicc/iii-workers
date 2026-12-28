// The authority for a declared copy. Only a person's Review can authorize deliver_on_allow.
import type { Redacted } from "effect";
import { Effect, Option } from "effect";

import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import {
  allowCovers,
  copies,
  isOf,
  sameReaders,
} from "./declared-copy-records.ts";
import type { Reviewed } from "./declared-copy-records.ts";
import { perAccountCopy } from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { nameFor } from "./declared-places.ts";
import { deliveryKey } from "./delivery-rules.ts";
import { reviewStamp, scopesForReview } from "./review-scopes.ts";

export type Permission = "declared" | Reviewed;

/** Whether the account's key is still the one connect took over from where it was kept before. */
export const holdsTakenOver = ({
  secret,
  taken_over: takenOver,
}: Pick<AccountRecord, "secret" | "taken_over">): boolean =>
  takenOver !== undefined && takenOver === secret;

export const matchesReview = Effect.fnUntraced(function* matchesReview(
  service: Service,
  record: AccountRecord,
  stamp: string,
  token?: Redacted.Redacted
) {
  const scopes = yield* scopesForReview(service, record);
  return (
    Option.isSome(scopes) &&
    (yield* reviewStamp(service, record, scopes.value, token)) === stamp
  );
});

/**
 * Whether the account's credential may be copied for this declaration at all: it began on connect's
 * page, or, without a person's Allow to wait for, it is the key connect took over.
 */
export const mayBeCopied = (
  { onAllow }: Pick<Handover, "onAllow">,
  record: Pick<AccountRecord, "begun_on_page" | "secret" | "taken_over">
): boolean =>
  record.begun_on_page === true || (onAllow !== true && holdsTakenOver(record));

/** Carry the original decision to the write, even when getting a token renews it. */
export const permissionFor = Effect.fnUntraced(function* permissionFor(
  service: Service,
  handover: Handover,
  record: AccountRecord
) {
  if (!handover.onAllow && mayBeCopied(handover, record)) {
    return "declared" as const;
  }
  const key = deliveryKey(service.id, record.account, perAccountCopy(handover));
  const copy = Option.getOrUndefined(yield* copies.get(key));
  const name = yield* nameFor(service, handover, record.account);
  if (!handover.onAllow) {
    // Older copies can still carry a previous account's decision.
    return copy !== undefined &&
      isOf(copy, record) &&
      allowCovers(copy.allowed, record, name, handover.readers)
      ? ("declared" as const)
      : undefined;
  }
  const review = copy?.reviewed;
  if (
    record.begun_on_page !== true ||
    review?.scopes === undefined ||
    review.account_id !== record.account_id ||
    review.identity !== record.identity.id ||
    review.template !== handover.secret ||
    copy?.account !== record.account ||
    copy.secret !== name ||
    !sameReaders(copy.readers, handover.readers) ||
    !(yield* matchesReview(service, record, review.scopes))
  ) {
    return;
  }
  return { ...review, scopes: review.scopes };
});
