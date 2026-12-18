// The paths a service last named in `api.secret_answers`, kept by service id in its own collection,
// apart from the service's description and owner: connect::services::remove forgets the
// description, and a pinned id's owner record is deleted, but this set stays. Without it, a
// description registered after a remove would have nothing to be compared with, and a path whose
// answers hold key material would go back to the observable door while the suite's accounts stay
// connected. It is written only once a registration is taken, under the registration lock, and
// never deleted. An older connect neither reads nor deletes it.
import { Effect, Option, Schema } from "effect";

import { accountsOf, onOf, suiteOf } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { collection } from "./records.ts";
import { narrowedSaid, narrows } from "./secret-answers.ts";

const Kept = Schema.Struct({ paths: Schema.Array(Schema.String) });
const kept = collection("connect.secret-answers", Kept);

/** Whether accounts use an id: one turned it on, or one belongs to one of these suites. */
const inUse = (id: string, suites: ReadonlySet<string>) =>
  accountsOf().pipe(
    Effect.map((all) =>
      all.some(
        (record) => onOf(record)[id] !== undefined || suites.has(record.service)
      )
    )
  );

/**
 * Why a registration may not replace what is protected for its id, if it may not: it drops or
 * narrows an entry of the stored description's `api.secret_answers` or, with none stored, of the
 * set kept for the id, while accounts use the service (one turned it on, or its suite, stored or
 * given, has one). With no accounts there is nothing whose answers could leak, and it is taken. A
 * kept set that cannot be read counts as narrowed while accounts use it. Said without the paths.
 */
export const whyDropsSecretAnswers = Effect.fnUntraced(
  function* whyDropsSecretAnswers(
    stored: Option.Option<Service>,
    given: Service
  ) {
    const narrowed = Option.isSome(stored)
      ? narrows(stored.value.api.secret_answers ?? [], given)
      : yield* kept.read(given.id).pipe(
          Effect.map((read) => {
            if (read._tag === "absent") {
              return false;
            }
            return (
              read._tag === "unreadable" || narrows(read.value.paths, given)
            );
          })
        );
    if (!narrowed) {
      return;
    }
    const suites = new Set([suiteOf(given)]);
    if (Option.isSome(stored)) {
      suites.add(suiteOf(stored.value));
    }
    return (yield* inUse(given.id, suites)) ? narrowedSaid(given) : undefined;
  }
);

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((entry, at) => entry === b[at]);

/**
 * Keeps what a registration that was taken names as the id's protected set, replacing the one
 * before: a set that grew, or, with no accounts, whatever it names now, none included. Writes
 * nothing when the set is unchanged, or when none was kept and none is named.
 */
export const keepSecretAnswers = Effect.fnUntraced(function* keepSecretAnswers(
  service: Service
) {
  const paths = service.api.secret_answers ?? [];
  const before = yield* kept.get(service.id);
  const unchanged = Option.isSome(before)
    ? sameList(before.value.paths, paths)
    : paths.length === 0;
  if (!unchanged) {
    yield* kept.set(service.id, { paths: [...paths] });
  }
});
