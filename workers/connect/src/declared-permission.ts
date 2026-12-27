// The authority for a declared copy. Only a person's Review can authorize deliver_on_allow.
import type { Redacted } from "effect";
import { Effect, Option } from "effect";

import type { AccountRecord } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import {
  allowCovers,
  copies,
  isOf,
  nameFor,
  sameReaders,
} from "./declared-copy-records.ts";
import type { Reviewed } from "./declared-copy-records.ts";
import { perAccountCopy } from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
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

/** Carry the original decision to the write, even when getting a token renews it. */
export const permissionFor = Effect.fnUntraced(function* permissionFor(
  service: Service,
  handover: Handover,
  record: AccountRecord
) {
  if (
    !handover.onAllow &&
    (record.begun_on_page === true || holdsTakenOver(record))
  ) {
    return "declared" as const;
  }
  const key = deliveryKey(service.id, record.account, perAccountCopy(handover));
  const copy = Option.getOrUndefined(yield* copies.get(key));
  const name = nameFor(handover, record.account);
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
