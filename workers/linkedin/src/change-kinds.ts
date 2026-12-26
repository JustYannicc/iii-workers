// The kinds of function a change is made of, and what they share: a preview, which fills in
// LinkedIn's form, reads it right before Save and saves nothing, and a save, published in the
// person's name (`onBehalf: "sends"`), which asks for the person's approval first and takes the
// same input. contracts.ts and adds.ts build on these.
import { Schema, Struct } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeId, NeedsPersonApproval } from "person-approval/contract";
import { takesOnly } from "person-approval/line";
import { AccountName } from "web-sessions/contracts";
import { Failure, UnexpectedPage } from "web-sessions/site";

import { guardOf } from "./guard.ts";
import { Changed, EntryId, ProfileAudience } from "./shapes.ts";

export const failures = [Failure, UnexpectedPage] as const;
export const Errors = Schema.Union(failures);
/**
 * A save fails as a read does, and also when the person did not approve exactly it. A failure
 * once Save was pressed is web-sessions' MaybeDone (among Failure): read the profile back.
 */
export const SaveErrors = Schema.Union([...failures, NeedsPersonApproval]);

export const account = Schema.optionalKey(AccountName);

/** Who sees a change LinkedIn's form does not say: one of the arguments the person approves. */
export const audience = ProfileAudience;

/** Fields of an input: schemas that need no service to decode or encode, as the wire wants. */
export type Plain = Readonly<
  Record<
    string,
    Schema.Top & {
      readonly DecodingServices: never;
      readonly EncodingServices: never;
    }
  >
>;

export const profileId = (id: string) => `linkedin::profile::${id}`;

/** A change's preview: it opens the form and reads it, saving nothing and asking nobody. */
export const previewing = (id: string, description: string) => ({
  description: `Previews ${id}, saving nothing: ${description} Fills in LinkedIn's form and returns the change in words and what the form shows right before Save; ${id} with the same input saves it once the person agrees.`,
  error: Errors,
  guard: guardOf("read"),
  id: `${id}::preview`,
  output: Changed,
  readOnly: true,
});

/**
 * What every save is: published in the person's name for others to see (`onBehalf: "sends"`), so
 * it runs only on the person's approval of exactly that call, and its describe function says in
 * one line what the call would do.
 */
export const saving = (id: string) => ({
  approvalDescribe: describeId({ id }),
  error: SaveErrors,
  guard: guardOf("write"),
  id,
  onBehalf: "sends" as const,
  output: Changed,
});

/** A change: its preview, and its save, which takes the same input and no other field. */
export const change = <Fields extends Plain>(
  id: string,
  description: string,
  fields: Fields
) => {
  const input = takesOnly(Schema.Struct({ account, audience, ...fields }));
  return {
    preview: defineFunction({
      ...previewing(profileId(id), description),
      input,
    }),
    save: defineFunction({ ...saving(profileId(id)), description, input }),
  };
};

/** The same fields, each optional. */
export const optional = Struct.map(Schema.optionalKey);

/** An edit's fields, every one optional, in what the edit's input holds. */
type Edit<Fields extends Plain> = {
  readonly [Name in keyof Fields]?: Fields[Name]["Type"];
};

/**
 * An edit names a field the form reads back as given, so the save has something of the person's
 * to hold the form to right before Save: `shownBack` says whether the input does.
 */
const shownChange = <Fields extends Plain>(
  shownBack: (input: Edit<Fields>) => boolean,
  says: string
) =>
  Schema.makeFilter((input: Edit<Fields>) => (shownBack(input) ? true : says));

export const editOf = <Fields extends Plain>(
  id: string,
  description: string,
  fields: Fields,
  shownBack: (input: Edit<Fields>) => boolean,
  says: string
) => {
  const input = takesOnly(
    Schema.Struct({
      account,
      audience,
      id: EntryId,
      ...optional(fields),
    })
  ).check(shownChange(shownBack, says));
  return {
    preview: defineFunction({
      ...previewing(profileId(id), description),
      input,
    }),
    save: defineFunction({ ...saving(profileId(id)), description, input }),
  };
};
