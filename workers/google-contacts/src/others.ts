// The handlers for other contacts.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { copyOtherContact, listOtherContacts } from "./contracts.ts";
import {
  DETAIL_FIELDS,
  detailsOf,
  GooglePerson,
  personOf,
  Text,
} from "./person.ts";
import { service } from "./service.ts";
import { takesAll } from "./takes.ts";

// otherContacts.list's readMask for the CONTACT source allows these (no organizations).
const OTHER_FIELDS = "names,emailAddresses,phoneNumbers,photos";

export const listOtherContactsLive = implement(listOtherContacts, (input) =>
  Effect.gen(function* list() {
    const log = yield* EvlogLogger;
    // https://developers.google.com/people/api/rest/v1/otherContacts/list#response-body
    const answer = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: "/v1/otherContacts",
        query: {
          pageSize: input.limit ?? 100,
          pageToken: input.page_token,
          readMask: OTHER_FIELDS,
        },
      })
      .pipe(
        service.as(
          Schema.Struct({
            nextPageToken: Text,
            otherContacts: Schema.optionalKey(Schema.Array(GooglePerson)),
            totalSize: Schema.optionalKey(Schema.Int),
          })
        )
      );
    const people = (answer.otherContacts ?? []).map(personOf);
    log.set({ other_contacts: { listed: people.length } });
    return {
      next_page_token: answer.nextPageToken ?? null,
      people,
      total: answer.totalSize ?? null,
    };
  })
);

export const copyOtherContactLive = implement(copyOtherContact, (input) =>
  Effect.gen(function* copy() {
    yield* takesAll(copyOtherContact, input);
    const log = yield* EvlogLogger;
    const id = input.resource_name.slice("otherContacts/".length);
    const person = yield* service
      .send({
        account: input.account,
        body: {
          copyMask: "emailAddresses,names,phoneNumbers",
          readMask: DETAIL_FIELDS,
        },
        method: "POST",
        params: { id },
        path: `/v1/otherContacts/{id}:copyOtherContactToMyContactsGroup`,
      })
      .pipe(service.as(GooglePerson));
    log.set({
      other_contacts: {
        copied: input.resource_name,
        saved_as: person.resourceName,
      },
    });
    return detailsOf(person);
  })
);
