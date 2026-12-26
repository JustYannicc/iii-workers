// An input the person is asked for before a request needs it (connect::inputs::ask), and whom it is
// for: a new password for one user is typed for that user, and goes to no other. What was asked for and
// given so is kept apart from an account's other inputs, in a field and under a secret name of their
// own. So a connect from before this never finds such a value: it says that the input is not given,
// and cannot send it for somebody else.
import { Option, Schema } from "effect";

import type { AccountRecord } from "./accounts.ts";
import { aheadSecret, inputSecret } from "./input-names.ts";

/** One input asked for ahead, or given for somebody, until a time. */
export type Ahead = NonNullable<AccountRecord["inputs_ahead"]>[number];

/** How long an ask stands, and how long a value given for somebody is kept: the page says so. */
export const KEPT_MS = 60 * 60 * 1000;

export const untilFrom = (at: string) =>
  new Date(Date.parse(at) + KEPT_MS).toISOString();

/** Whether a time that was noted has come. */
export const isPast = (until: string, at: string) =>
  Date.parse(until) <= Date.parse(at);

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
 * The marker for an input given for one person, by the id connect was asked for it with. It is one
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
