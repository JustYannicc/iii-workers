// The kinds of function a change is made of, and what they share: a preview, which fills in
// LinkedIn's form, reads it right before Save and saves nothing, and a save, published in the
// person's name (`onBehalf: "sends"`), which asks for the person's approval first and takes the
// same input. contracts.ts and adds.ts build on these.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import type { asked } from "person-approval/line";
import { Failure, UnexpectedPage } from "web-sessions/site";

import { guardOf } from "./guard.ts";
import { Changed } from "./shapes.ts";

export const failures = [Failure, UnexpectedPage] as const;
export const Errors = Schema.Union(failures);
/**
 * A save fails as a read does, and also when the person did not approve exactly it. A failure
 * once Save was pressed is web-sessions' MaybeDone (among Failure): read the profile back.
 */
export const SaveErrors = Schema.Union([...failures, NeedsPersonApproval]);

export const profileId = (id: string) => `linkedin::profile::${id}`;

/** A change's preview: it opens the form and reads it, saving nothing and asking nobody. */
export const previewing = (id: string, title: string, description: string) => ({
  title: `${title} (preview)`,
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
export const saving = (id: string, title: string) => ({
  title,
  approvalDescribe: describeId({ id }),
  error: SaveErrors,
  guard: guardOf("write"),
  id,
  onBehalf: "sends" as const,
  output: Changed,
});

/** The input a person's line holds, and what the describe function takes and answers (asks.ts). */
type Ask<I extends object> = ReturnType<typeof asked<I>>;

/**
 * A change: its preview and its save, which take the same input and no other field, and what the
 * person approving the save reads. The preview refuses what the save would, so the person is never
 * asked for a call whose line could not show them all of it.
 */
export const change = <I extends object>(
  id: string,
  title: string,
  description: string,
  { described, input }: Ask<I>
) => {
  const save = defineFunction({
    ...saving(profileId(id), title),
    description,
    input,
  });
  return {
    describe: describeContract({ ...save, input: described }),
    preview: defineFunction({
      ...previewing(profileId(id), title, description),
      input,
    }),
    save,
  };
};
