// What a call names by id has a name at Atlassian, which the call carries and the person reads. It
// is read again once they approved, and held to what they read. A look-up answers undefined when
// Atlassian leaves out what is asked, so a name nobody could read refuses the call. This is what
// every look-up is made of; the look-ups are in the files beside it.
import { asking, grantedLater, one, textAt } from "atlassian";
import type { Given, Name } from "atlassian";
import { Effect, Schema } from "effect";

import type { Failure } from "../contracts/shared.ts";
import { service } from "../service.ts";
import { JIRA } from "../site.ts";
import type { siteOf } from "../site.ts";

export type Site = Effect.Success<ReturnType<typeof siteOf>>;

export type Fails = typeof Failure.Type;

export type Needs =
  | Effect.Services<ReturnType<Site["send"]>>
  | Effect.Services<ReturnType<typeof siteOf>>;

export type Reads = Name<Site, Fails, Needs>;

export const text = Schema.optionalKey(Schema.NullOr(Schema.String));
export const Named = Schema.Struct({ name: text });

export const known = (value: string | null | undefined) => value ?? undefined;

/** Every one of `found`; undefined when one is missing. */
export const all = (found: readonly (string | undefined)[]) => {
  const there = found.filter((each) => each !== undefined);
  return there.length === found.length ? there : undefined;
};

/** The right Jira's own look-up of a person needs; an account signed in before it was asked for lacks it. */
export const LOOK_UP = { oauth: true, scopes: [["read:jira-user"]] };

/**
 * What people are called, by their account ids, in that order. An account that may not ask is told
 * to sign in again, unsent: Atlassian's 401 would count against its sign-in.
 */
export const people = (ids: readonly string[], at: Site) =>
  grantedLater(service)(at.account, LOOK_UP).pipe(
    Effect.andThen(
      Effect.all(
        ids.map((accountId) =>
          at
            .send({ method: "GET", path: `${JIRA}/user`, query: { accountId } })
            .pipe(
              service.as(Schema.Struct({ displayName: text })),
              Effect.map(({ displayName }) => known(displayName))
            )
        )
      )
    ),
    Effect.map(all)
  );

/** How a function of this worker asks. */
export const asks = asking<Site, Fails, Needs>({ people });

export const idAt = (given: Given, field: string) =>
  textAt(given, ...field.split(".")) ?? "";

/** The ids a path is filled with, each by the field of the call it stands in. */
export const idsAt = (given: Given, fields: Readonly<Record<string, string>>) =>
  Object.fromEntries(
    Object.entries(fields).map(([param, field]) => [param, idAt(given, field)])
  );

export const has = (field: string) => (given: Given) =>
  textAt(given, ...field.split(".")) !== undefined;

/** A thing whose own address answers `{ name }`; `of` are the fields its ids stand in. */
export const named = (
  description: string,
  of: readonly string[],
  read: (at: Site, given: Given) => ReturnType<Site["send"]>,
  when?: (given: Given) => boolean
): Reads =>
  one({
    description,
    of,
    read: (given, at) =>
      read(at, given).pipe(
        service.as(Named),
        Effect.map(({ name }) => known(name))
      ),
    ...(when !== undefined && { when }),
  });
