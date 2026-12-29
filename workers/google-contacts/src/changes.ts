// The handlers that change saved contacts. An update reads the contact first: Google wants the
// contact's sources and etag sent back with the change (people.updateContact), and the read lets a
// caller's etag refuse a change made since they looked.
import { wasNotSent } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { PartNotKept, PartsNotNamed } from "./asks.ts";
import { bodyOf, Entry, heldBy } from "./body.ts";
import {
  Changed,
  createPeople,
  ServiceRefused,
  createPerson,
  deletePeople,
  deletePerson,
  describeDeletePeople,
  describeDeletePerson,
  updatePeople,
  updatePerson,
} from "./contracts.ts";
import { ContactFields } from "./contracts/person.ts";
import { letBackIn } from "./groups.ts";
import { keeping, undoing } from "./keeps.ts";
import { deletePersonLine } from "./lines.ts";
import { personAt, stillCalled, stillKnown } from "./people.ts";
import {
  DETAIL_FIELDS,
  detailsOf,
  etagOf,
  GooglePerson,
  PersonResponse,
  placesOf,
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

const Entries = Schema.Array(Entry);

const Words = Schema.Record(Schema.String, Schema.Json);

/**
 * What the fields a change names hold now and what they will, both in the words of a write: an entry
 * keeps the parts the change does not name. Fails with PartNotKept when a change could not put all
 * of it back, and with PartsNotNamed when nobody could say what becomes of a part. Google leaves an
 * empty field out; one it answers in another way fails, so that nothing unread is lost.
 */
const replacedIn = Effect.fnUntraced(function* replacedIn(
  change: Change,
  raw: typeof Raw.Type,
  mask: readonly string[]
) {
  const { resource_name } = change;
  const held = yield* Effect.all(
    mask.map((field) =>
      Effect.succeed(raw[field] ?? []).pipe(
        service.as(Entries),
        Effect.map((entries) => ({
          ...heldBy(field, entries),
          places: placesOf(entries),
        }))
      )
    )
  );
  const parts = held.flatMap(({ lost }) => lost);
  if (parts.length > 0) {
    return yield* new PartNotKept({ parts, resource_name });
  }
  const { etag: _, resource_name: __, ...fields } = change;
  const given = yield* Effect.succeed(fields).pipe(service.as(Words));
  const laid = held.map(({ name, places, value }) => {
    const next = keeping(name, value, given[name] ?? null, places);
    return { ...next, before: undoing(name, value, next.value), name };
  });
  const open = laid.flatMap((each) => each.open);
  if (open.length > 0) {
    return yield* new PartsNotNamed({ entries: open, resource_name });
  }
  const fieldsOf = (which: "before" | "value") =>
    Effect.succeed(
      Object.fromEntries(laid.map((each) => [each.name, each[which]]))
    ).pipe(service.as(ContactFields));
  return { before: yield* fieldsOf("before"), next: yield* fieldsOf("value") };
});

/** The groups a change takes the contact out of. */
const leftBy = ({ labels }: Change, { memberships = [] }: GooglePerson) =>
  labels === undefined
    ? []
    : memberships.flatMap(({ contactGroupMembership }) => {
        const name = contactGroupMembership?.contactGroupResourceName;
        return name === undefined || labels.includes(name) ? [] : [name];
      });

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
    const { mask } = bodyOf(change);
    const { before, next } = yield* replacedIn(change, raw, mask);
    return {
      before,
      current,
      leaves: leftBy(change, current),
      mask,
      person: { ...raw, ...bodyOf(next).body },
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
    const { before, current, leaves, mask, person } = yield* prepare(
      input.account,
      input
    );
    log.set({ people: { fields: mask, resource_name: input.resource_name } });
    yield* letBackIn(input.account, leaves);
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

const NEEDS_PERSON = new Set(["AccountNotFound", "SignInRequired"]);
/** Whether a request failed before it went out, so that nothing was written. */
const isUnsent = (failure: { readonly _tag: string }) =>
  NEEDS_PERSON.has(failure._tag) || wasNotSent(failure);

/** Google's codes that leave open whether the change was made: its own errors and lost time. */
const OPEN_CODES = new Set([1, 2, 4, 13, 14, 15]);

/** What came of one contact of several: Google answers for each of them. */
interface Result {
  /** Google's status code for it; 0 when it said none. */
  readonly code: number;
  readonly result: "changed" | "refused" | "unknown";
}

const resultOf = (answer: typeof PersonResponse.Type | undefined): Result => {
  const code = answer?.status?.code ?? 0;
  if (code === 0) {
    return {
      code,
      result: answer?.person === undefined ? "unknown" : "changed",
    };
  }
  return { code, result: OPEN_CODES.has(code) ? "unknown" : "refused" };
};

export const updatePeopleLive = implement(updatePeople, (input) =>
  Effect.gen(function* updateMany() {
    yield* takesAll(updatePeople, input);
    const log = yield* EvlogLogger;
    const prepared = yield* Effect.forEach(
      input.contacts,
      (change) => prepare(input.account, change),
      { concurrency: 8 }
    );
    yield* letBackIn(
      input.account,
      prepared.flatMap(({ leaves }) => leaves)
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
        batch_failure: null,
        before: [],
        people: unchanged.map((each) => detailsOf(each.current)),
        refused: [],
        unknown: [],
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
        Effect.map(({ updateResult = {} }) => ({
          batch_failure: null,
          updateResult,
        })),
        // Google does not say that a request it refuses as a whole wrote nothing, so the answer has
        // to hand back what was there, which a failure could not.
        Effect.catchIf(
          (failure) => !isUnsent(failure),
          (failure) =>
            Effect.succeed({
              batch_failure:
                failure._tag === "ServiceRefused"
                  ? {
                      code: failure.code ?? null,
                      failure: failure._tag,
                      status: failure.status,
                    }
                  : { code: null, failure: failure._tag, status: null },
              updateResult: {},
            })
        )
      );
    const updated = new Map(Object.entries(answer.updateResult));
    // In the order the contacts were given, whether they changed or not.
    const answered = new Map(
      [
        ...[...updated.values()].flatMap((each) =>
          each.person === undefined ? [] : [detailsOf(each.person)]
        ),
        ...unchanged.map((each) => detailsOf(each.current)),
      ].map((person) => [person.resource_name, person])
    );
    const results = changing.map(({ before, name }) => ({
      before: { ...before, resource_name: name },
      name,
      ...resultOf(updated.get(name)),
    }));
    const refused = results.flatMap(({ code, name, result }) =>
      result === "refused" ? [{ code, resource_name: name }] : []
    );
    const unknown = results.flatMap(({ name, result }) =>
      result === "unknown" ? [name] : []
    );
    log.set({
      people: {
        batch_failure: answer.batch_failure,
        refused: refused.length,
        unknown: unknown.length,
      },
    });
    return {
      batch_failure: answer.batch_failure,
      before: results.flatMap((each) =>
        each.result === "refused" ? [] : [each.before]
      ),
      people: input.contacts.flatMap((change) => {
        const person = answered.get(change.resource_name);
        return person === undefined ? [] : [person];
      }),
      refused,
      unknown,
    };
  })
);

export const deletePersonLive = implement(deletePerson, (input) =>
  Effect.gen(function* remove() {
    yield* requirePersonApproval(deletePerson);
    yield* takesAll(deletePerson, input);
    const log = yield* EvlogLogger;
    yield* stillCalled(input.account, [input.resource_name], [input.name]);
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
    yield* requirePersonApproval(deletePeople);
    const log = yield* EvlogLogger;
    const resourceNames = input.contacts.map((each) => each.resource_name);
    yield* stillKnown(input.account, input.contacts);
    yield* service.send({
      account: input.account,
      body: { resourceNames },
      method: "POST",
      path: "/v1/people:batchDeleteContacts",
    });
    log.set({ people: { deleted: resourceNames.length } });
    return { deleted: resourceNames };
  })
);

export const describeDeletePersonLive = describing(
  describeDeletePerson,
  deletePersonLine
);
export const describeDeletePeopleLive = implementDescription(
  describeDeletePeople,
  describeDeletePeople.line
);
