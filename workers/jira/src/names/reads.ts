// What a call names by id has a name at Jira, which the call carries and the person reads. It is
// read again once they approved, and held to what they read. A look-up answers undefined when Jira
// leaves out what is asked, so a name nobody could read refuses the call. This is what every
// look-up is made of; the look-ups are in the files beside it.
import { asking, one, textAt } from "atlassian";
import type { Given, Name } from "atlassian";
import { Effect, Schema } from "effect";

import type { Failure } from "../contracts/shared.ts";
import { service } from "../service.ts";
import { API } from "../site.ts";
import type { siteOf } from "../site.ts";

export type Site = Effect.Success<ReturnType<typeof siteOf>>;

export type Fails = typeof Failure.Type;

export type Needs =
  | Effect.Services<ReturnType<Site["send"]>>
  | Effect.Services<ReturnType<typeof siteOf>>;

export type Reads = Name<Site, Fails, Needs>;

export const text = Schema.optionalKey(Schema.NullOr(Schema.String));

export const Named = Schema.Struct({ name: text });

export const Whose = Schema.optionalKey(
  Schema.NullOr(Schema.Struct({ displayName: text }))
);

export const known = (value: string | null | undefined) => value ?? undefined;

/** Every one of `found`; undefined when one is missing. */
export const all = (found: readonly (string | undefined)[]) => {
  const there = found.filter((each) => each !== undefined);
  return there.length === found.length ? there : undefined;
};

/** What people are called, by their account ids, in that order. */
export const people = (ids: readonly string[], at: Site) =>
  Effect.all(
    ids.map((accountId) =>
      at
        .send({ method: "GET", path: `${API}/user`, query: { accountId } })
        .pipe(
          service.as(Schema.Struct({ displayName: text })),
          Effect.map(({ displayName }) => known(displayName))
        )
    )
  ).pipe(Effect.map(all));

/** How a function of this worker asks. */
export const asks = asking<Site, Fails, Needs>({ people });

export const path = (field: string) => field.split(".");

export const idAt = (given: Given, field: string) =>
  textAt(given, ...path(field)) ?? "";

/** The issue a call is about: the generated functions call it issueIdOrKey, our own key. */
export const issueOf = (given: Given) =>
  textAt(given, "issueIdOrKey") ?? textAt(given, "key") ?? "";

export const has = (field: string) => (given: Given) =>
  textAt(given, ...path(field)) !== undefined;

type ReadsById = (at: Site, id: string) => ReturnType<Site["send"]>;
const nameBy =
  (isItsOwn: boolean) =>
  (description: string, read: ReadsById) =>
  (field: string): Reads =>
    one({
      description,
      of: isItsOwn ? [field] : [],
      read: (given, at) =>
        read(at, idAt(given, field)).pipe(
          service.as(Named),
          Effect.map(({ name }) => known(name))
        ),
      when: has(field),
    });

/** A thing whose own address answers `{ name }`, by the id in `field`. */
export const namedAt = nameBy(true);

/** The same for a thing two can share the name of: the line has its id beside it (`withId`). */
export const sharedNameAt = nameBy(false);
