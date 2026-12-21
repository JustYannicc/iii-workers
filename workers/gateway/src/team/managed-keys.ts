// Rows 7 and 8: an administrator lists and revokes members' keys through
// Access's own key administration. Access checks the administrator session
// again and records list and revoke in access_audit in the same transaction,
// so a confirmed answer needs no pool_admin_audit row; every other answer
// gets one, as a refusal of a session that verified.
import {
  AccessExchangeError,
  isAccessDenied,
  isAccessForbidden,
  isAccessKeyMissing,
  isAccessRateLimited,
} from "access/client";
import type { boundAccessClient } from "access/client";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { AdminStep, StepResult } from "./managed-admin.ts";
import { unavailable, unknown } from "./managed-framing.ts";
import type { Answer } from "./managed-framing.ts";

export type KeyAccess = Pick<
  ReturnType<typeof boundAccessClient>,
  "listKeys" | "revokeKey"
>;

const strict = { onExcessProperty: "error" } as const;
const ListInput = Schema.Struct({
  offset: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 999_999_999 })
  ),
});
const RevokeInput = Schema.Struct({
  credential: Schema.String.check(Schema.isUUID(4)),
});

// What Access's client threw, or undefined for anything that is not an Error.
const refusal = (error: Error | undefined, write: boolean): Answer => {
  if (isAccessDenied(error)) {
    return { status: 401, code: "access_denied" };
  }
  if (isAccessForbidden(error)) {
    return { status: 403, code: "access_denied" };
  }
  if (isAccessRateLimited(error)) {
    return { status: 429, code: "rate_limited", retryAfter: 1 };
  }
  if (write && isAccessKeyMissing(error)) {
    return { status: 404, code: "key_missing" };
  }
  // A revocation that may have reached Access is uncertain; a read is not.
  return write &&
    !(error instanceof AccessExchangeError && error.reason === "unavailable")
    ? unknown
    : unavailable;
};

const answered = (body: Schema.Json): StepResult => ({
  data: Buffer.from(JSON.stringify(body)),
  journal: false,
});

export const listKeysStep = (
  access: KeyAccess
): AdminStep<typeof ListInput.Type> => ({
  action: "keys.list",
  decode: (value) =>
    Option.getOrUndefined(Schema.decodeUnknownOption(ListInput)(value, strict)),
  run: async (_principal, session, { offset }, signal) => {
    try {
      const { keys, next } = await access.listKeys(session, offset, signal);
      return answered({
        keys: keys.map(({ credential, kind, expiresAt }) => ({
          credential,
          kind,
          expiresAt,
        })),
        next,
      });
    } catch (error) {
      return {
        answer: refusal(error instanceof Error ? error : undefined, false),
        journal: true,
      };
    }
  },
});

export const revokeKeyStep = (
  access: KeyAccess
): AdminStep<typeof RevokeInput.Type> => ({
  action: "keys.revoke",
  decode: (value) =>
    Option.getOrUndefined(
      Schema.decodeUnknownOption(RevokeInput)(value, strict)
    ),
  run: async (_principal, session, { credential }, signal) => {
    try {
      await access.revokeKey(session, credential, signal);
      return answered({ revoked: true });
    } catch (error) {
      return {
        answer: refusal(error instanceof Error ? error : undefined, true),
        journal: true,
      };
    }
  },
});
