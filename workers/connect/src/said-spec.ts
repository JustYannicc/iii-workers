// The shape of what connect says, without its words: a phrase's id and its arguments, as a failure
// carries it (`said`) and an account record stores it. The words are in said.ts, which checks a
// spec against its table; this module holds no table, so a service's contracts and a page can
// carry the shape without connect's sentences.
import * as Schema from "effect/Schema";

/** A service's or a suite's name as registration takes it: letters, digits, spaces and .&'+()- */
export const NAME_PATTERN = /^[A-Za-z0-9 .&'+()-]{1,48}$/u;

/** A machine code as a service's description may declare one, or an OAuth code connect knows. */
export const CODE_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/u;

/** A phrase's id: lowercase words joined by dots, such as `api.not-answered`. */
const PHRASE_ID_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z0-9_-]+)+$/u;

/** An argument's name: what kind of value it holds is in the name (said.ts). */
const ARG_NAME_PATTERN = /^[a-z][a-z0-9]{0,23}$/u;

/** A string argument: a registered name or a code, never anything longer or wider. */
const TEXT_ARG_PATTERN = /^[A-Za-z0-9 .&'+()_:-]{1,64}$/u;

/**
 * One file's phrases: each id starts with the file's name, and each template writes an argument
 * as `{{name}}`. What kind of value an argument holds is in its name (said.ts).
 */
export type Phrases<File extends string> = Readonly<
  Record<`${File}.${string}`, string>
>;

/** A phrase's id and its arguments, as stored and carried. */
export interface Saying {
  readonly args: { readonly [name: string]: SaidArg };
  readonly id: string;
}

/** One argument: a name or a code, a whole number, or another phrase. */
export type SaidArg = number | string | Saying;

/** What a failure carries beside its rendered reason, and what an account record stores. */
export const SaidSpec: Schema.Codec<Saying> = Schema.Struct({
  args: Schema.Record(
    Schema.String.check(Schema.isPattern(ARG_NAME_PATTERN)),
    Schema.Union([
      Schema.Int,
      Schema.String.check(Schema.isPattern(TEXT_ARG_PATTERN)),
      Schema.suspend((): Schema.Codec<Saying> => SaidSpec),
    ])
  ),
  id: Schema.String.check(Schema.isPattern(PHRASE_ID_PATTERN)),
}).annotate({
  description:
    "What connect said, as the id of one of its phrases and that phrase's arguments: a registered name, a whole number, a declared code or another phrase. reason is this, rendered.",
});

/**
 * A failure's reason: what connect said, rendered from `said`. On a failure connect built, only its
 * own words; on one another worker built, whatever that worker wrote.
 */
export const SaidReason = Schema.String.annotate({
  description:
    "Why, in connect's own words when connect raised it: its phrase (said) rendered, never a service's message, an address, an identity or a label.",
});
