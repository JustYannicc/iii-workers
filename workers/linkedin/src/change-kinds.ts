// The kinds of function a change is made of, and what they share: a preview, which reads
// LinkedIn's form and saves nothing, and a save, published in the person's name (`onBehalf:
// "sends"`), which asks for the person's approval first. contracts.ts and adds.ts build on these.
import { Schema, Struct } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeId, NeedsPersonApproval } from "person-approval/contract";
import { AccountName } from "web-sessions/contracts";
import { Failure, UnexpectedPage } from "web-sessions/site";

import { ExitNodeRequired } from "./exit-node.ts";
import { guardOf } from "./guard.ts";
import { Approved, Changed, EntryId } from "./shapes.ts";

export const failures = [Failure, UnexpectedPage, ExitNodeRequired] as const;
export const Errors = Schema.Union(failures);
/** A save fails as a read does, and also when the person did not approve exactly it. */
export const SaveErrors = Schema.Union([...failures, NeedsPersonApproval]);

export const account = Schema.optionalKey(AccountName);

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
  description: `Previews ${id}, saving nothing: ${description} Returns the change in words, what the form shows now, and the previews ${id} takes as approved once the person agrees.`,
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

/** A change: its preview, and its save, which takes the preview's digests. */
export const change = <Fields extends Plain>(
  id: string,
  description: string,
  fields: Fields
) => ({
  preview: defineFunction({
    ...previewing(profileId(id), description),
    input: Schema.Struct({ account, ...fields }),
  }),
  save: defineFunction({
    ...saving(profileId(id)),
    description,
    input: Schema.Struct({ account, approved: Approved, ...fields }),
  }),
});

/** An edit names at least one field to change. */
const someChange = <Fields extends Plain>(fields: Fields) => {
  const names = Object.keys(fields);
  return Schema.makeFilter(
    (input: { readonly [Name in keyof Fields]?: Fields[Name]["Type"] }) =>
      names.some((name) => name in input)
        ? true
        : `name at least one of ${names.join(", ")} to change`
  );
};

/** The same fields, each optional. */
export const optional = Struct.map(Schema.optionalKey);

export const editOf = <Fields extends Plain>(
  id: string,
  description: string,
  fields: Fields
) => ({
  preview: defineFunction({
    ...previewing(profileId(id), description),
    input: Schema.Struct({ account, id: EntryId, ...optional(fields) }).check(
      someChange(fields)
    ),
  }),
  save: defineFunction({
    ...saving(profileId(id)),
    description,
    input: Schema.Struct({
      account,
      approved: Approved,
      id: EntryId,
      ...optional(fields),
    }).check(someChange(fields)),
  }),
});
