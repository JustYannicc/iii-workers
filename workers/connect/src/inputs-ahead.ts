// An input the person is asked for before a request needs it (connect::inputs::ask), and whom it is
// for: a new password for one user is typed for that user, and goes to no other. What was asked for and
// given so is kept apart from an account's other inputs, in a field and under a secret name of their
// own. So a connect from before this never finds such a value: it says that the input is not given,
// and cannot send it for somebody else.
import { Option, Predicate, Schema } from "effect";

import type { AccountRecord } from "./accounts.ts";
import { aheadSecret, inputSecret } from "./input-names.ts";
import { fillPath } from "./path-template.ts";
import type { Saying } from "./said-spec.ts";
import { say } from "./said.ts";
import type { Said } from "./said.ts";

/** One input asked for ahead, or given for somebody, until a time. */
export type Ahead = NonNullable<AccountRecord["inputs_ahead"]>[number];

/** How long an ask stands, and how long a value given for somebody is kept: the page says so. */
export const KEPT_MS = 60 * 60 * 1000;

export const untilFrom = (at: string) =>
  new Date(Date.parse(at) + KEPT_MS).toISOString();

/** What a clock that is set right moves by without anything being wrong. */
export const SLACK_MS = 60 * 1000;

/**
 * Whether a time that was noted has come. One further away than anything is kept was noted by a clock
 * that was ahead, and counts as over: the hour of it would last as long as that clock was wrong.
 */
export const isPast = (until: string, at: string) => {
  const left = Date.parse(until) - Date.parse(at);
  return left <= 0 || left > KEPT_MS + SLACK_MS;
};

/** The longest id and name taken of whom an input is for. */
const MOST_ID = 512;
const MOST_NAME = 320;

/**
 * What makes a line read otherwise than it is written: a control or line break, and whatever shows
 * nothing or turns the direction. Joiners and variation selectors are part of how names are written.
 */
const HIDDEN =
  /[\p{Cc}\p{Zl}\p{Zp}]|(?![\u200C\u200D\p{Variation_Selector}])\p{Default_Ignorable_Code_Point}/u;
const VISIBLE = /[\p{L}\p{N}]/u;

const isWithin = (text: string, most: number) =>
  text.length > 0 && text.length <= most;

/** Whether a request's path can carry it, as connect fills one: not `..`, nor half a character. */
const fitsPath = (id: string) =>
  id.isWellFormed() && fillPath("/{id}", { id }).ok;

/**
 * Why whom an input is asked for cannot be taken, if it cannot. The id is the service's own and only
 * compared, so any that a request can name is taken; one that it can't is refused before the person
 * types anything for it. The name is what the person reads.
 */
export const whyNotWhom = (
  isForOne: boolean,
  whom: Ahead["for"]
): Said | undefined => {
  if (isForOne !== (whom !== undefined)) {
    return say(
      whom === undefined ? "inputs.for-whom-unsaid" : "inputs.for-nobody"
    );
  }
  if (whom === undefined) {
    return undefined;
  }
  if (!isWithin(whom.id, MOST_ID) || !fitsPath(whom.id)) {
    return say("inputs.whom-id", { count: MOST_ID });
  }
  return isWithin(whom.name, MOST_NAME) &&
    !HIDDEN.test(whom.name) &&
    VISIBLE.test(whom.name)
    ? undefined
    : say("inputs.whom-name", { count: MOST_NAME });
};

/** What stands on the account for an input (service:name) now: one whose time has come does not. */
export const aheadOf = (
  { inputs_ahead: all = [] }: Pick<AccountRecord, "inputs_ahead">,
  key: string,
  at: string
): Ahead | undefined =>
  all.find(({ input, until }) => input === key && !isPast(until, at));

/** The account without what stands for these inputs. */
export const withoutAhead = (
  { inputs_ahead: all = [], ...current }: AccountRecord,
  keys: readonly string[]
): AccountRecord => {
  const left = all.filter(({ input }) => !keys.includes(input));
  return left.length === 0 ? current : { ...current, inputs_ahead: left };
};

/** What stands on the account that is for one person, asked for or given. */
export const forOneOf = ({
  inputs_ahead: all = [],
}: Pick<AccountRecord, "inputs_ahead">) =>
  all.filter(({ for: whom }) => whom !== undefined);

/** The account without what is for one person, as it gets another key. */
export const withoutTheirs = (current: AccountRecord): AccountRecord =>
  withoutAhead(
    current,
    forOneOf(current).map(({ input }) => input)
  );

/** The account with this in place of what stood for the input: one at a time. */
export const withAhead = (
  current: AccountRecord,
  ahead: Ahead
): AccountRecord => {
  const others = withoutAhead(current, [ahead.input]).inputs_ahead ?? [];
  return { ...current, inputs_ahead: [...others, ahead] };
};

// The value lies in one secret with whom it is for, so that the two are never read apart.
const Kept = Schema.fromJsonString(
  Schema.Struct({ for: Schema.String, value: Schema.String })
);
const readsKept = Schema.decodeUnknownOption(Kept);

export const keptFor = (id: string, value: string) =>
  JSON.stringify({ for: id, value });

/** The value a secret keeps for this very person; none when it is another's, or no such secret. */
export const valueFor = (id: string, kept: string): Option.Option<string> =>
  readsKept(kept).pipe(
    Option.filter((held) => held.for === id),
    Option.map(({ value }) => value)
  );

/** Between an input's name, which holds none, and whom it is for. */
const FOR = ":";

/**
 * The marker for an input given for one person, by the id connect was asked for it with. The request
 * names the same id where the input's description says so (`whom`), or connect refuses it. It is one
 * text, so a connect from before this knows no input of that name and refuses the request unsent.
 */
export const inputFor = (name: string, id: string) => ({
  $input: `${name}${FOR}${id}`,
});

/** What a marker names: an input, and whom it is for when it says so. */
export const namedBy = (
  marker: string
): { readonly name: string; readonly whom?: string } => {
  const at = marker.indexOf(FOR);
  return at === -1
    ? { name: marker }
    : { name: marker.slice(0, at), whom: marker.slice(at + FOR.length) };
};

/** The secret an input is kept under: one for somebody has a name of its own. */
export const secretOf = (
  service: string,
  account: string,
  name: string,
  isForOne: boolean
) => (isForOne ? aheadSecret : inputSecret)(service, account, name);

/** A recorded input (service:name) as its service and its name. */
export const partsOf = (given: string) => {
  const at = given.indexOf(":");
  return { name: given.slice(at + 1), service: given.slice(0, at) };
};

/** The secret a recorded input is kept under, from its record. */
export const keptUnder = (account: string, given: string, isForOne = false) => {
  const { name, service } = partsOf(given);
  return secretOf(service, account, name, isForOne);
};

/** What connect says of an input for one person that a request cannot take along (inputs.ts). */
const NOT_THEIRS = new Set<unknown>([
  "inputs.given-for-another",
  "inputs.not-given-for",
  "inputs.taken-for-one",
]);

/**
 * Whether connect refused a request because its input for one person is not given for them
 * (`notGivenFor` in inputs.ts), what is given waits for somebody else (`givenForAnother`), or another
 * request took it just then (`goneMeanwhile`), from what the refusal carries: the phrase inside the sentence that names the service.
 */
export const isNotGivenFor = (said: Saying | undefined): boolean => {
  const { reason } = said?.args ?? {};
  return (
    said?.id === "inputs.refused" &&
    Predicate.isObject(reason) &&
    NOT_THEIRS.has(reason.id)
  );
};
