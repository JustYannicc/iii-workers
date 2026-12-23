// When a key ends, asked of the service itself with that key (auth.ends): GitLab says it of a
// personal access token. It stands on the account, so the person is told in time as of any other
// end (ends.ts). Asked when a key is linked and at each of its checks; a service that cannot say
// now leaves what it said before.
import { Effect, Option, Schema } from "effect";

import { sameKey, updateAccount } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { sendAs } from "./api.ts";
import type { Service } from "./contracts.ts";

/** What a service says of an end: a time, a day being its first moment in UTC, or that there is none. */
const readSaid = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Unknown)
);
const readTime = Schema.decodeUnknownOption(Schema.NullOr(Schema.String));

/** Nobody waits longer for it: the key works by then, and the page would call it a failure. */
const PATIENCE = "3 seconds";

/** A time that names no zone is taken as UTC, as a day is, wherever this runs. */
const inUtc = (time: string) =>
  /^\d{4}-\d{2}-\d{2}[T ][\d:.]+$/u.test(time) ? `${time}Z` : time;

/** Asks when the account's key ends and notes it. Never fails: the account works all the same. */
export const noteKeyEnd = (service: Service, record: AccountRecord) =>
  Effect.gen(function* noted() {
    if (service.auth.type !== "api_key" || service.auth.ends === undefined) {
      return;
    }
    const { field, path } = service.auth.ends;
    const { body, status } = yield* sendAs(service, record, {
      method: "GET",
      path,
    }).pipe(Effect.timeout(PATIENCE));
    // An answer without the field says nothing; one with null says that the key has no end.
    const time = Option.flatMap(readSaid(body), (fields) =>
      readTime(fields[field])
    );
    if (status !== 200 || Option.isNone(time)) {
      return;
    }
    const at = time.value === null ? undefined : Date.parse(inUtc(time.value));
    if (Number.isNaN(at)) {
      return;
    }
    yield* updateAccount(record, (current) => {
      if (!sameKey(current, record)) {
        return current;
      }
      const { key_ends_at: _before, ...rest } = current;
      return at === undefined
        ? rest
        : { ...rest, key_ends_at: new Date(at).toISOString() };
    });
  }).pipe(
    // Swallowed on purpose: what was said before stands, and the next check asks again.
    Effect.catchCause((cause) =>
      Effect.logDebug("when a key ends could not be asked", cause)
    )
  );
