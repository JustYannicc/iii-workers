// The fields a write sets, as Google's Person: the body of a create or an update, and the Person
// fields it replaces (an update's updatePersonFields).
// https://developers.google.com/people/api/rest/v1/people#Person
import { given } from "connect/service";

import type { ContactFields } from "./contracts/person.ts";

/** What a change calls each of Google's fields. */
export const OURS: ReadonlyMap<string, keyof ContactFields> = new Map([
  ["addresses", "addresses"],
  ["biographies", "notes"],
  ["birthdays", "birthday"],
  ["emailAddresses", "emails"],
  ["events", "events"],
  ["imClients", "chat"],
  ["memberships", "labels"],
  ["names", "name"],
  ["nicknames", "nicknames"],
  ["organizations", "organizations"],
  ["phoneNumbers", "phones"],
  ["relations", "relations"],
  ["sipAddresses", "internet_calls"],
  ["urls", "websites"],
  ["userDefined", "custom_fields"],
]);

type Labelled = readonly { readonly value: string; readonly type?: string }[];

const labelled = (entries: Labelled) =>
  entries.map((each) => given({ type: each.type, value: each.value }));

const day = (date: { day: number; month: number; year?: number }) =>
  given({ day: date.day, month: date.month, year: date.year });

/**
 * The fields a write sets, as Google's Person, and the Person fields they replace. A field left
 * out is in neither.
 */
export const bodyOf = (fields: ContactFields) => {
  const body: Record<string, unknown> = {};
  const put = <V>(
    target: string,
    value: V | undefined,
    write: (value: V) => unknown
  ) => {
    if (value !== undefined) {
      body[target] = write(value);
    }
  };
  put("addresses", fields.addresses, (addresses) =>
    addresses.map((each) =>
      given({
        city: each.city,
        country: each.country,
        postalCode: each.postal_code,
        region: each.region,
        streetAddress: each.street,
        type: each.type,
      })
    )
  );
  put("birthdays", fields.birthday, (birthday) =>
    birthday === null ? [] : [{ date: day(birthday) }]
  );
  put("imClients", fields.chat, (chat) =>
    chat.map((each) =>
      given({
        protocol: each.protocol,
        type: each.type,
        username: each.username,
      })
    )
  );
  put("userDefined", fields.custom_fields, (custom) =>
    custom.map((each) => ({ key: each.key, value: each.value }))
  );
  put("emailAddresses", fields.emails, labelled);
  put("events", fields.events, (events) =>
    events.map((each) => given({ date: day(each.date), type: each.type }))
  );
  put("sipAddresses", fields.internet_calls, labelled);
  put("memberships", fields.labels, (labels) =>
    labels.map((name) => ({
      contactGroupMembership: { contactGroupResourceName: name },
    }))
  );
  put("names", fields.name, (name) => [
    given({
      familyName: name.family,
      givenName: name.given,
      honorificPrefix: name.prefix,
      honorificSuffix: name.suffix,
      middleName: name.middle,
      phoneticFamilyName: name.phonetic_family,
      phoneticGivenName: name.phonetic_given,
      phoneticMiddleName: name.phonetic_middle,
    }),
  ]);
  put("nicknames", fields.nicknames, (nicknames) =>
    nicknames.map((value) => ({ value }))
  );
  put("biographies", fields.notes, (notes) =>
    notes === null ? [] : [{ contentType: "TEXT_PLAIN", value: notes }]
  );
  put("organizations", fields.organizations, (organizations) =>
    organizations.map((each) =>
      given({ department: each.department, name: each.name, title: each.title })
    )
  );
  put("phoneNumbers", fields.phones, labelled);
  put("relations", fields.relations, (relations) =>
    relations.map((each) => given({ person: each.person, type: each.type }))
  );
  put("urls", fields.websites, labelled);
  return { body, mask: Object.keys(body).toSorted() };
};
