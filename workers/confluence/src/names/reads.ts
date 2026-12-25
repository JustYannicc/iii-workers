// What a call names by id has a name at Confluence, which the call carries and the person reads. It
// is read again once they approved, and held to what they read. A look-up answers undefined when
// Confluence leaves out what is asked, so a name nobody could read refuses the call. This is what
// every look-up is made of; the look-ups are in the files beside it.
import { asking, one, textAt } from "atlassian";
import type { Given, Name } from "atlassian";
import { Effect, Schema } from "effect";

import { ANYONE, GROUP } from "../apart.ts";
import type { Failure } from "../contracts/shared.ts";
import { isAnyone } from "../lists.ts";
import { service } from "../service.ts";
import type { siteOf } from "../site.ts";
import { mentions } from "../texts.ts";

export type Site = Effect.Success<ReturnType<typeof siteOf>>;

export type Fails = typeof Failure.Type;

export type Needs =
  | Effect.Services<ReturnType<Site["send"]>>
  | Effect.Services<ReturnType<typeof siteOf>>;

export type Reads = Name<Site, Fails, Needs>;

export const text = Schema.optionalKey(Schema.NullOr(Schema.String));

export const maybe = <A>(schema: Schema.Codec<A, unknown>) =>
  Schema.optionalKey(Schema.NullOr(schema));

export const known = <A>(value: A | null | undefined) => value ?? undefined;

/** Every one of `found`; undefined when one is missing. */
export const all = (found: readonly (string | undefined)[]) => {
  const there = found.filter((each) => each !== undefined);
  return there.length === found.length ? there : undefined;
};

/** What somebody is called, by their account id; whoever is not signed in is nobody's name. */
export const personName = (
  at: Site,
  accountId: string
): Effect.Effect<string | undefined, Fails, Needs> =>
  isAnyone(accountId)
    ? Effect.succeed(ANYONE)
    : at
        .send({ method: "GET", path: `${at.v1}/user`, query: { accountId } })
        .pipe(
          service.as(Schema.Struct({ displayName: text, publicName: text })),
          Effect.map(
            ({ displayName, publicName }) =>
              known(displayName) ?? known(publicName)
          )
        );

/** What a group is called, by its id: Confluence takes a name in some places, and here never. */
export const groupName = (at: Site, id: string) =>
  at.send({ method: "GET", path: `${at.v1}/group/by-id`, query: { id } }).pipe(
    service.as(Schema.Struct({ id: text, name: text })),
    Effect.map((group) => (group.id === id ? known(group.name) : undefined))
  );

/** What somebody or a group is called, by the kind and the id Confluence gives. */
export const whoItIs = (
  at: Site,
  type: string | null | undefined,
  id: string | null | undefined
): Effect.Effect<string | undefined, Fails, Needs> => {
  if (id === null || id === undefined || id === "") {
    return Effect.succeed(undefined);
  }
  if (type === "group") {
    return groupName(at, id).pipe(
      Effect.map((name) => (name === undefined ? undefined : `${GROUP}${name}`))
    );
  }
  return type === "user" ? personName(at, id) : Effect.succeed(undefined);
};

/** What people are called, by their account ids, in that order. */
const people = (ids: readonly string[], at: Site) =>
  Effect.all(ids.map((id) => personName(at, id))).pipe(Effect.map(all));

/** How a function of this worker asks. */
export const asks = asking<Site, Fails, Needs>({
  mentions,
  people,
  standsForMany: (id) => (isAnyone(id) ? ANYONE : undefined),
});

export const path = (field: string) => field.split(".");

export const idAt = (given: Given, field: string) =>
  textAt(given, ...path(field)) ?? "";

export const has = (field: string) => (given: Given) =>
  textAt(given, ...path(field)) !== undefined;

/** One name read of the thing `field` names; none when the call does not have the field. */
export const oneOf = (
  description: string,
  field: string,
  read: (
    at: Site,
    id: string,
    given: Given
  ) => Effect.Effect<string | undefined, Fails, Needs>,
  of: readonly string[] = [field]
): Reads =>
  one({
    description,
    of,
    read: (given, at) => read(at, idAt(given, field), given),
    when: has(field),
  });
