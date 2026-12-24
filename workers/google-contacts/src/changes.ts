// The handlers that change saved contacts. An update reads the contact first: Google wants the
// contact's sources and etag sent back with the change (people.updateContact), and the read lets a
// caller's etag refuse a change made since they looked.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { AsksFirst, heldTo } from "./asks.ts";
import { bodyOf, OURS } from "./body.ts";
import {
  Changed,
  createPeople,
  ServiceRefused,
  createPerson,
  deletePeople,
  deletePerson,
  deletePhoto,
  describeReplacePhoto,
  replacePhoto,
  updatePeople,
  updatePerson,
  updatePhoto,
} from "./contracts.ts";
import type { ContactFields } from "./contracts.ts";
import { replacePhotoLine } from "./lines.ts";
import { personAt } from "./people.ts";
import {
  DETAIL_FIELDS,
  detailsOf,
  etagOf,
  GooglePerson,
  personOf,
  PersonResponse,
} from "./person.ts";
import { service } from "./service.ts";
import { describing, takesAll } from "./takes.ts";

type Change = ContactFields & {
  readonly resource_name: string;
  readonly etag?: string;
};

const Raw = Schema.Record(Schema.String, Schema.Unknown);

/**
 * Google's own refusal of a change made since the read (400, FAILED_PRECONDITION: the etag is not
 * the contact's), as the same Changed the worker's own check raises.
 */
export const changedSince =
  (resourceName: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError((failure) =>
        failure instanceof ServiceRefused &&
        failure.status === 400 &&
        failure.code === "FAILED_PRECONDITION"
          ? new Changed({ resource_name: resourceName })
          : failure
      )
    );

const Entries = Schema.Array(Schema.Record(Schema.String, Schema.Json));

/**
 * All that the fields a change replaces hold now, by the names the change gives them. Google
 * leaves an empty field out; one it answers in another way fails, so that nothing unread is lost.
 */
const replacedIn = (raw: typeof Raw.Type, mask: readonly string[]) =>
  Effect.all(
    mask.map((field) =>
      Effect.succeed(raw[field] ?? []).pipe(
        service.as(Entries),
        Effect.map(
          (entries) =>
            [
              OURS.get(field) ?? field,
              entries.map(({ metadata: _, ...entry }) => entry),
            ] as const
        )
      )
    )
  ).pipe(Effect.map((fields) => Object.fromEntries(fields)));

/**
 * The contact as Google has it now, with the change laid over it, and the fields it replaces.
 * Fails with Changed when the caller's etag is not the contact's.
 */
const prepare = (account: string | undefined, change: Change) =>
  Effect.gen(function* prepareChange() {
    // The contact's own data only: a profile's entries sent back would put a second value in
    // fields a contact may hold once (names, birthdays, notes), which Google refuses.
    const answer = yield* service.send({
      account,
      method: "GET",
      ...personAt(change.resource_name),
      query: {
        personFields: DETAIL_FIELDS,
        sources: "READ_SOURCE_TYPE_CONTACT",
      },
    });
    const current = yield* Effect.succeed(answer).pipe(
      service.as(GooglePerson)
    );
    const raw = yield* Effect.succeed(answer).pipe(service.as(Raw));
    if (change.etag !== undefined && change.etag !== etagOf(current)) {
      return yield* new Changed({ resource_name: change.resource_name });
    }
    const { body, mask } = bodyOf(change);
    return {
      before: yield* replacedIn(raw, mask),
      current,
      mask,
      person: { ...raw, ...body },
    };
  });

export const createPersonLive = implement(createPerson, (input) =>
  Effect.gen(function* create() {
    yield* takesAll(createPerson, input);
    const log = yield* EvlogLogger;
    const person = yield* service
      .send({
        account: input.account,
        body: bodyOf(input).body,
        method: "POST",
        path: "/v1/people:createContact",
        query: { personFields: DETAIL_FIELDS },
      })
      .pipe(service.as(GooglePerson));
    log.set({ people: { created: person.resourceName } });
    return detailsOf(person);
  })
);

export const createPeopleLive = implement(createPeople, (input) =>
  Effect.gen(function* createMany() {
    yield* takesAll(createPeople, input);
    const log = yield* EvlogLogger;
    const answer = yield* service
      .send({
        account: input.account,
        body: {
          contacts: input.contacts.map((each) => ({
            contactPerson: bodyOf(each).body,
          })),
          readMask: DETAIL_FIELDS,
        },
        method: "POST",
        path: "/v1/people:batchCreateContacts",
      })
      .pipe(
        service.as(
          Schema.Struct({
            createdPeople: Schema.optionalKey(Schema.Array(PersonResponse)),
          })
        )
      );
    const people = (answer.createdPeople ?? []).flatMap((each) =>
      each.person === undefined ? [] : [detailsOf(each.person)]
    );
    log.set({
      people: { asked: input.contacts.length, created: people.length },
    });
    return { people };
  })
);

export const updatePersonLive = implement(updatePerson, (input) =>
  Effect.gen(function* update() {
    yield* takesAll(updatePerson, input);
    const log = yield* EvlogLogger;
    const { before, current, mask, person } = yield* prepare(
      input.account,
      input
    );
    log.set({ people: { fields: mask, resource_name: input.resource_name } });
    if (mask.length === 0) {
      return { ...detailsOf(current), before };
    }
    const updated = yield* service
      .send({
        account: input.account,
        body: person,
        method: "PATCH",
        ...personAt(input.resource_name, ":updateContact"),
        query: {
          personFields: DETAIL_FIELDS,
          updatePersonFields: mask.join(","),
        },
      })
      .pipe(service.as(GooglePerson), changedSince(input.resource_name));
    return { ...detailsOf(updated), before };
  })
);

export const updatePeopleLive = implement(updatePeople, (input) =>
  Effect.gen(function* updateMany() {
    yield* takesAll(updatePeople, input);
    const log = yield* EvlogLogger;
    const prepared = yield* Effect.forEach(
      input.contacts,
      (change) => prepare(input.account, change),
      { concurrency: 8 }
    );
    // A contact that changes nothing is answered as read and not sent. The rest share one mask:
    // a contact that does not change a field another one changes gets it back as read.
    const changing = prepared.flatMap((each, index) => {
      const name = input.contacts[index]?.resource_name;
      return each.mask.length === 0 || name === undefined
        ? []
        : [{ ...each, name }];
    });
    const unchanged = prepared.filter((each) => each.mask.length === 0);
    const mask = [...new Set(changing.flatMap((each) => each.mask))].toSorted();
    log.set({
      people: {
        asked: input.contacts.length,
        changed: changing.length,
        fields: mask,
      },
    });
    if (changing.length === 0) {
      return {
        before: [],
        people: unchanged.map((each) => detailsOf(each.current)),
      };
    }
    const answer = yield* service
      .send({
        account: input.account,
        body: {
          contacts: Object.fromEntries(
            changing.map((each) => [each.name, each.person])
          ),
          readMask: DETAIL_FIELDS,
          updateMask: mask.join(","),
        },
        method: "POST",
        path: "/v1/people:batchUpdateContacts",
      })
      .pipe(
        service.as(
          Schema.Struct({
            updateResult: Schema.optionalKey(
              Schema.Record(Schema.String, PersonResponse)
            ),
          })
        ),
        changedSince(changing.map((each) => each.name).join(", "))
      );
    // In the order the contacts were given, whether they changed or not.
    const answered = new Map(
      [
        ...Object.values(answer.updateResult ?? {}).flatMap((each) =>
          each.person === undefined ? [] : [detailsOf(each.person)]
        ),
        ...unchanged.map((each) => detailsOf(each.current)),
      ].map((person) => [person.resource_name, person])
    );
    return {
      before: changing.map(({ before, name }) => ({
        fields: before,
        resource_name: name,
      })),
      people: input.contacts.flatMap((change) => {
        const person = answered.get(change.resource_name);
        return person === undefined ? [] : [person];
      }),
    };
  })
);

export const deletePersonLive = implement(deletePerson, (input) =>
  Effect.gen(function* remove() {
    yield* takesAll(deletePerson, input);
    const log = yield* EvlogLogger;
    yield* service.send({
      account: input.account,
      method: "DELETE",
      ...personAt(input.resource_name, ":deleteContact"),
    });
    log.set({ people: { deleted: input.resource_name } });
    return { deleted: input.resource_name };
  })
);

export const deletePeopleLive = implement(deletePeople, (input) =>
  Effect.gen(function* removeMany() {
    yield* takesAll(deletePeople, input);
    const log = yield* EvlogLogger;
    yield* service.send({
      account: input.account,
      body: { resourceNames: input.resource_names },
      method: "POST",
      path: "/v1/people:batchDeleteContacts",
    });
    log.set({ people: { deleted: input.resource_names.length } });
    return { deleted: input.resource_names };
  })
);

const PhotoAnswer = Schema.Struct({ person: GooglePerson });

const sendPhoto = Effect.fnUntraced(function* sendPhoto(input: {
  readonly account?: string | undefined;
  readonly photo: string;
  readonly resource_name: string;
}) {
  const log = yield* EvlogLogger;
  const { person } = yield* service
    .send({
      account: input.account,
      body: { personFields: DETAIL_FIELDS, photoBytes: input.photo },
      method: "PATCH",
      ...personAt(input.resource_name, ":updateContactPhoto"),
    })
    .pipe(service.as(PhotoAnswer));
  log.set({
    people: {
      photo_bytes: Math.floor((input.photo.length * 3) / 4),
      resource_name: input.resource_name,
    },
  });
  return detailsOf(person);
});

/** The contact's own name and photos; the photo of a Google profile is not the contact's. */
const nameAndPhotos = (account: string | undefined, resourceName: string) =>
  service
    .send({
      account,
      method: "GET",
      ...personAt(resourceName),
      query: {
        personFields: "names,photos",
        sources: "READ_SOURCE_TYPE_CONTACT",
      },
    })
    .pipe(service.as(GooglePerson));

export const updatePhotoLive = implement(updatePhoto, (input) =>
  Effect.gen(function* setPhoto() {
    yield* takesAll(updatePhoto, input);
    const { photos = [] } = yield* nameAndPhotos(
      input.account,
      input.resource_name
    );
    // Google gives a contact without a photo its default one. An answer with none does not say.
    if (photos.length === 0 || photos.some((each) => each.default !== true)) {
      return yield* new AsksFirst({
        function_id: replacePhoto.id,
        reason: "has_photo",
      });
    }
    return yield* sendPhoto(input);
  })
);

export const replacePhotoLive = implement(replacePhoto, (input) =>
  Effect.gen(function* replace() {
    yield* requirePersonApproval(replacePhoto);
    yield* takesAll(replacePhoto, input);
    const now = yield* nameAndPhotos(input.account, input.resource_name);
    yield* heldTo("other_name", personOf(now).name === input.name);
    return yield* sendPhoto(input);
  })
);
export const describeReplacePhotoLive = describing(
  describeReplacePhoto,
  replacePhotoLine
);

export const deletePhotoLive = implement(deletePhoto, (input) =>
  Effect.gen(function* removePhoto() {
    yield* takesAll(deletePhoto, input);
    const log = yield* EvlogLogger;
    const { person } = yield* service
      .send({
        account: input.account,
        method: "DELETE",
        ...personAt(input.resource_name, ":deleteContactPhoto"),
        query: { personFields: DETAIL_FIELDS },
      })
      .pipe(service.as(PhotoAnswer));
    log.set({ people: { resource_name: input.resource_name } });
    return detailsOf(person);
  })
);
