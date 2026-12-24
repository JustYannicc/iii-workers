// The fields a write sets, as Google's Person: the body of a create or an update, and the Person
// fields it replaces (an update's updatePersonFields).
// https://developers.google.com/people/api/rest/v1/people#Person
import { given } from "connect/service";
import { Predicate } from "effect";

import { isMain } from "./contracts/person.ts";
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

/** Google's fields a contact holds once, or that have no main entry. */
const WITHOUT_MAIN = new Set([
  "biographies",
  "birthdays",
  "memberships",
  "names",
]);

/** Whether one entry of Google's `field` can be the contact's main one. */
export const hasMain = (field: string) => !WITHOUT_MAIN.has(field);

/** How Google marks the main entry of a field, for the contact itself and not its profile. */
const metadataOf = (entry: Parameters<typeof isMain>[0]) =>
  isMain(entry) ? { sourcePrimary: true } : undefined;

type Labelled = readonly {
  readonly main?: boolean;
  readonly type?: string;
  readonly value: string;
}[];

const labelled = (entries: Labelled) =>
  entries.map((each) =>
    given({ metadata: metadataOf(each), type: each.type, value: each.value })
  );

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
        metadata: metadataOf(each),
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
        metadata: metadataOf(each),
        protocol: each.protocol,
        type: each.type,
        username: each.username,
      })
    )
  );
  put("userDefined", fields.custom_fields, (custom) =>
    custom.map((each) =>
      given({ key: each.key, metadata: metadataOf(each), value: each.value })
    )
  );
  put("emailAddresses", fields.emails, labelled);
  put("events", fields.events, (events) =>
    events.map((each) =>
      given({
        date: day(each.date),
        metadata: metadataOf(each),
        type: each.type,
      })
    )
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
    nicknames.map((each) =>
      Predicate.isString(each)
        ? { value: each }
        : given({ metadata: metadataOf(each), value: each.value })
    )
  );
  put("biographies", fields.notes, (notes) =>
    notes === null ? [] : [{ contentType: "TEXT_PLAIN", value: notes }]
  );
  put("organizations", fields.organizations, (organizations) =>
    organizations.map((each) =>
      given({
        department: each.department,
        metadata: metadataOf(each),
        name: each.name,
        title: each.title,
      })
    )
  );
  put("phoneNumbers", fields.phones, labelled);
  put("relations", fields.relations, (relations) =>
    relations.map((each) =>
      given({
        metadata: metadataOf(each),
        person: each.person,
        type: each.type,
      })
    )
  );
  put("urls", fields.websites, labelled);
  return { body, mask: Object.keys(body).toSorted() };
};
