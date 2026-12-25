// Merging contacts, as Google Contacts' Merge does it, with the API's own reads, one update and
// one delete. Every field Google lets a change write is read and carried over (combine.ts), so
// deleting the other contacts loses nothing a change could have kept.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { MergedNotDeleted } from "./asks.ts";
import { changedSince } from "./changes.ts";
import { combine, Contact, MERGE_FIELDS } from "./combine.ts";
import { describeMergePeople, mergePeople } from "./contracts/deletes.ts";
import { mergeLine } from "./lines.ts";
import { personAt, stillCalled } from "./people.ts";
import { DETAIL_FIELDS, detailsOf, GooglePerson } from "./person.ts";
import { service } from "./service.ts";
import { describing, takesAll } from "./takes.ts";

const readContact = (account: string | undefined, name: string) =>
  service
    .send({
      account,
      method: "GET",
      ...personAt(name),
      query: {
        personFields: MERGE_FIELDS,
        sources: "READ_SOURCE_TYPE_CONTACT",
      },
    })
    .pipe(service.as(Contact));

export const mergePeopleLive = implement(mergePeople, (input) =>
  Effect.gen(function* merge() {
    yield* requirePersonApproval(mergePeople);
    yield* takesAll(mergePeople, input);
    const log = yield* EvlogLogger;
    yield* stillCalled(input.account, input.resource_names, input.names);
    const [keep, ...rest] = input.resource_names;
    const read = yield* Effect.forEach(
      input.resource_names,
      (name) => readContact(input.account, name),
      { concurrency: 4 }
    );
    const [kept, ...others] = read;
    if (keep === undefined || kept === undefined) {
      return yield* Effect.die(
        new Error("a merge names at least two contacts")
      );
    }
    const fields = combine(kept, others);
    const mask = Object.keys(fields).toSorted();
    log.set({ people: { deleted: rest.length, fields: mask, merged: keep } });
    const merged =
      mask.length === 0
        ? yield* Effect.succeed(kept).pipe(service.as(GooglePerson))
        : yield* service
            .send({
              account: input.account,
              body: { ...kept, ...fields },
              method: "PATCH",
              ...personAt(keep, ":updateContact"),
              query: {
                personFields: DETAIL_FIELDS,
                updatePersonFields: mask.join(","),
              },
            })
            .pipe(service.as(GooglePerson), changedSince(keep));
    // The others are deleted only after the kept contact holds what they had, so a failure in
    // between leaves copies rather than losing anything. Google's delete takes no etag: a change
    // made to another contact between the read and the delete is lost with it.
    yield* service
      .send({
        account: input.account,
        body: { resourceNames: rest },
        method: "POST",
        path: "/v1/people:batchDeleteContacts",
      })
      .pipe(
        Effect.mapError(
          (failure) =>
            new MergedNotDeleted({
              merged: keep,
              not_deleted: rest,
              reason: failure.message,
            })
        )
      );
    return { deleted: rest, merged: detailsOf(merged) };
  })
);

export const describeMergePeopleLive = describing(
  describeMergePeople,
  mergeLine
);
