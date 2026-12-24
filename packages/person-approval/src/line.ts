// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does.
// Whom it reaches, an address, an amount and an account are never shortened: two may differ only in
// what would be left out. A call whose line still does not fit is refused by its contract
// (`asked`). It needs no Node, so a contract can import it.
import * as Schema from "effect/Schema";

/** What the gate shows of a line. */
const SHOWN = 256;

const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/** Characters nobody sees, that turn the direction of what follows them, or that end its line. */
const TURNING =
  /[\u0085\u00AD\u061C\u200B\u200C\u200E\u200F\u2028-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

/** A whole text in quotes, with what could pass for the end of it escaped. */
export const whole = (words: string) =>
  JSON.stringify(words).replaceAll(
    TURNING,
    (turning) => `\\u${turning.codePointAt(0)?.toString(16).padStart(4, "0")}`
  );

/** The start of a text in quotes, at most `most` characters as shown, cut between characters. */
export const quoted = (words: string, most: number) => {
  if (words.length <= most && whole(words).length <= most) {
    return whole(words);
  }
  let start = "";
  // One more than fits, so a long text is not taken apart to its end.
  for (const { segment } of characters.segment(words.slice(0, most + 1))) {
    if (whole(`${start}${segment}…`).length > most) {
      break;
    }
    start += segment;
  }
  return whole(`${start}…`);
};

/** A sentence of this module's own, cut to what the gate shows. */
const quotedLess = (words: string) =>
  words.length <= SHOWN ? words : `${words.slice(0, SHOWN - 1)}…`;

/** A long text as `quoted` has it, with how long it is when not all of it is shown. */
export const sized = (words: string, most: number) => {
  const shown = quoted(words, most);
  return shown === whole(words)
    ? shown
    : `${shown} (${words.length} characters)`;
};

const asAccount = (account: string | undefined) =>
  account === undefined ? "default account" : `account ${whole(account)}`;

/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [120, 90, 60, 45, 36, 30, 24, 20, 16, 12, 10] as const;

/** Whether the gate shows all of a line. */
export const isShown = (line: string) => line.length <= SHOWN;

/**
 * The line a person approves: what the call does (`says`, given how long each of its texts may be),
 * then whose account it is and the id it names. The id says nothing to a person and is in the call,
 * so it is left out before a text is shortened. The shortest line when none fits.
 */
export const fitted = (
  says: (most: number) => string,
  account: string | undefined,
  id?: string
) => {
  const lines = LENGTHS.flatMap((most) => {
    const line = `${says(most)}. As ${asAccount(account)}`;
    return id === undefined ? [line] : [`${line} (${id})`, line];
  });
  return lines.find(isShown) ?? lines.at(-1) ?? "";
};

type Fields = Readonly<Record<string, Schema.Codec<unknown, unknown>>>;
const Rest = Schema.Record(Schema.String, Schema.Unknown);
type Given = typeof Rest.Type;

/** A struct, whose fields are read to name one it does not take. */
type Fielded<I> = Schema.Codec<I, unknown> & { readonly fields: Fields };

/** What the engine itself puts beside what a caller sent. */
const ENGINES = "_caller_worker_id";

/**
 * Names a field the function does not take. A struct alone drops it in silence, and the call would
 * then do something else than its caller, and the person, were told.
 */
const otherField = (fields: Fields, given: Given): string | undefined => {
  const other = Object.keys(given).find(
    (name) => !Object.hasOwn(fields, name) && name !== ENGINES
  );
  return other === undefined
    ? undefined
    : `it takes no field ${quoted(other, 40)}, only ${Object.keys(fields).join(", ")}`;
};

/** The same fields, keeping any others beside them. */
const open = (fields: Fields) =>
  Schema.StructWithRest(Schema.Struct(fields), [Rest]);

const TOO_LONG =
  "the person could not read all of what it does in the 256 characters they are shown: do less in one call, or let them do it themselves";

/**
 * The input of a function that asks the person, and the line they read. The input refuses, before
 * anyone is asked, a field the function does not take, what `wrong` says no approval helps, and a
 * call whose line does not fit. The gate can ask for the line of such a call too, so `described`,
 * the input of the describe function, takes it, and `line` then says that it will be refused:
 *
 * ```ts
 * const invite = asked(Schema.Struct({ … }), inviteLine);
 * export const inviteGuest = defineFunction({ …, input: invite.input });
 * export const describeInvite = describeContract({ ...inviteGuest, input: invite.described });
 * implementDescription(describeInvite, invite.line);
 * ```
 */
export const asked = <I extends object>(
  struct: Fielded<I>,
  lineOf: (input: I) => string,
  wrong?: (input: I) => string | undefined
) => {
  const { fields } = struct;
  const whyNot = (input: I) =>
    wrong?.(input) ?? (isShown(lineOf(input)) ? undefined : TOO_LONG);
  return {
    described: open(fields).pipe(
      Schema.refine(Schema.is(Schema.toType(struct)))
    ),
    input: open(fields)
      .check(
        Schema.makeFilter((given: Given) => otherField(fields, given) ?? true)
      )
      .pipe(
        Schema.decodeTo(struct),
        Schema.check(Schema.makeFilter((input: I) => whyNot(input) ?? true))
      ),
    line: (input: I) => {
      const why =
        otherField(fields, Object.fromEntries(Object.entries(input))) ??
        whyNot(input);
      return why === undefined
        ? lineOf(input)
        : quotedLess(`This will be refused: ${why}`);
    },
  };
};
