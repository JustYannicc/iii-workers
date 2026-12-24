// The line a person approves. The gate shows 256 characters of it, so its author says of every
// value what may happen to it: `cut` for words that may be shortened where it can be seen (a title,
// a note's text), `exact` for what two of may differ only in what would be left out (an address, a
// file's name, a person, an account). `line` takes no plain text among its values, so none gets in
// without that choice. `asked` holds the function to its line: a call whose line cannot show the
// exact ones whole is refused by the contract, and the person reads that it will be. It needs no
// Node, so a contract can import it.
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { constUndefined } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as SchemaTransformation from "effect/SchemaTransformation";

const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/** Characters nobody sees, that turn the direction of what follows them, or that end its line. */
const TURNING =
  /[\u0085\u00AD\u061C\u200B\u200C\u200E\u200F\u2028-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

/** A whole text in quotes, with what could pass for the end of it escaped. */
const whole = (words: string) =>
  JSON.stringify(words).replaceAll(
    TURNING,
    (turning) => `\\u${turning.codePointAt(0)?.toString(16).padStart(4, "0")}`
  );

/** The start of a text in quotes, at most `most` characters as shown, cut between characters. */
const started = (words: string, most: number) => {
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

const SAYS: unique symbol = Symbol("a piece of the line a person approves");

/** A piece of a line, which only this module makes: it says itself with each `cut` text at most `most` long. */
export interface Said {
  readonly [SAYS]: (most: number) => string;
}

const said = (says: (most: number) => string): Said => ({ [SAYS]: says });

/** Words that may be shortened, in quotes: a title, a text, a name the person knows by its start. */
export const cut = (words: string): Said =>
  said((most) => started(words, most));

/** What is never shortened, in quotes: an address, a file's name, a person, an account, a tag. */
export const exact = (words: string): Said => said(() => whole(words));

/** A type that is some literals, never any text: what the worker's author wrote, no caller's words. */
type Literal<S extends string> = string extends S ? never : S;

/** Words of the worker's own, without quotes: only what is a literal in its source. */
export const own = <const S extends string>(words: S & Literal<S>): Said =>
  said(() => words);

/** A line, or a part of one: `` line`Delete ${cut(title)} for good` ``. */
export const line = (
  words: TemplateStringsArray,
  ...values: readonly (Said | number)[]
): Said =>
  said((most) =>
    words
      .map((text, at) => {
        const value = values[at];
        if (value === undefined) {
          return text;
        }
        return `${text}${Predicate.isNumber(value) ? value : value[SAYS](most)}`;
      })
      .join("")
  );

/** Nothing, where a part is left out. */
export const nothing = line``;

/** The pieces one after the other, with commas between them. */
export const joined = (pieces: readonly Said[]): Said =>
  said((most) => pieces.map((piece) => piece[SAYS](most)).join(", "));

/** Every name, none left out or shortened. */
export const exactList = (names: readonly string[]): Said =>
  joined(names.map(exact));

/** As many of the names as fit in three times `most`, at least one, and how many more there are. */
export const cutList = (names: readonly string[]): Said =>
  said((most) => {
    const shown: string[] = [];
    let length = 0;
    for (const name of names) {
      const next = started(name, most);
      length += next.length + 2;
      if (shown.length > 0 && length > 3 * most) {
        break;
      }
      shown.push(next);
    }
    const more = names.length - shown.length;
    return `${shown.join(", ")}${more === 0 ? "" : ` and ${more} more`}`;
  });

/** How many of something: `1 note`, `3 notes`. */
export const count = <const S extends string>(
  many: number,
  one: S & Literal<S>
): Said => said(() => `${many} ${one}${many === 1 ? "" : "s"}`);

const two = (value: number) => String(value).padStart(2, "0");

/** A moment in UTC, whichever zone it is given in: `2026-12-11 20:15 UTC`. */
export const moment = (instant: string): Said =>
  Option.match(DateTime.make(instant), {
    onNone: () => exact(instant),
    onSome: (at) => {
      const { day, hour, minute, month, year } = DateTime.toPartsUtc(at);
      return said(
        () =>
          `${year}-${two(month)}-${two(day)} ${two(hour)}:${two(minute)} UTC`
      );
    },
  });

/** What the gate shows of a line. */
const SHOWN = 256;

/** The worker's own words, cut to what the gate shows. */
const clipped = (words: string) =>
  words.length <= SHOWN ? words : `${words.slice(0, SHOWN - 1)}…`;

/** How long each text that may be cut is, the longest that fits first. */
const LENGTHS = [120, 90, 60, 45, 36, 30, 24, 20, 16, 12, 10] as const;

/** Whose account a call acts for, and the id it names. */
export interface ActsFor {
  readonly account: string | undefined;
  readonly id?: string | number | undefined;
}

/**
 * The line a person approves, or undefined when it cannot show them all of it: what the call does,
 * then, for one that acts for a connected account, whose, and the id it names. The id says nothing
 * to a person and is in the call, so it is left out before a text is shortened.
 */
export const approvalLine = (what: Said, actsFor?: ActsFor) => {
  const account =
    actsFor?.account === undefined
      ? "default account"
      : `account ${whole(actsFor.account)}`;
  return LENGTHS.flatMap((most) => {
    const does = what[SAYS](most);
    if (actsFor === undefined) {
      return [does];
    }
    const as = `${does}. As ${account}`;
    return actsFor.id === undefined ? [as] : [`${as} (${actsFor.id})`, as];
  }).find((text) => text.length <= SHOWN);
};

/** The line of a call, from its input: undefined when it cannot be shown whole. */
export type LineOf<I> = (input: I) => string | undefined;

/** How the line of a call begins that is refused whatever the person answers; why follows. */
export const REFUSED = "This will be refused: ";

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const jsonOf = Schema.decodeUnknownOption(Schema.Json);
const jsonSent = Schema.decodeUnknownSync(Schema.Json);

/** What the engine itself puts beside what a caller sent. */
const ENGINES_OWN = "_caller_worker_id";

/** Where a field stands in a call: `guests`, `[1]`, `role`. */
type Path = readonly string[];

/** The fields of `sent` that are not in `taken`, inside lists and objects too. */
const missingFrom = (
  sent: Json,
  taken: Json | undefined,
  at: Path = []
): readonly Path[] => {
  if (isList(sent) && isList(taken)) {
    return sent.flatMap((each, index) =>
      missingFrom(each, taken[index], [...at, `[${index}]`])
    );
  }
  if (!isObject(sent) || !isObject(taken)) {
    return [];
  }
  return Object.entries(sent).flatMap(([name, value]) => {
    if (Object.hasOwn(taken, name)) {
      return missingFrom(value, taken[name], [...at, name]);
    }
    return at.length === 0 && name === ENGINES_OWN ? [] : [[...at, name]];
  });
};

/** `guests[1].role` */
const written = (path: Path) => path.join(".").replaceAll(".[", "[");

/** A name a field could have, or a place in a list. */
const NAME = /^(?:[A-Za-z_]\w{0,39}|\[\d+\])$/u;

/** The same for a failure, which is kept in traces: any other name could be a person's words. */
const withoutWords = (path: Path) =>
  written(path.map((name) => (NAME.test(name) ? name : "…")));

/** Most fields a failure names. */
const MOST_NAMED = 5;

/** What a contract takes, and what it leaves out of a call without a word. */
const taking = <I>(struct: Schema.Codec<I, unknown>) => {
  const codec = Schema.toCodecJson(struct);
  const taken = Schema.decodeUnknownOption(Schema.toEncoded(codec));
  // Its parts written out where they stand: a reference would point outside what is shown.
  const published = () => {
    const { definitions, schema } = Schema.toJsonSchemaDocument(struct, {
      referencePolicy: constUndefined,
    });
    return Object.keys(definitions).length === 0
      ? schema
      : { ...schema, $defs: definitions };
  };
  return {
    codec,
    /** The call as it is sent, shown to callers as what the function takes; `check` may refuse it. */
    sent: (check: (call: Json) => string | true) =>
      Schema.Json.check(
        Schema.makeFilter(check, {
          representation: { id: "person-approval/taking", payload: null },
          toJsonSchema: published,
        })
      ),
    /** The fields of a call that the function does not take; none when the struct refuses it anyway. */
    untaken: (call: Json): readonly Path[] =>
      Option.match(taken(call), {
        onNone: () => [],
        onSome: (kept) =>
          missingFrom(call, Option.getOrUndefined(jsonOf(kept))),
      }),
  };
};

/**
 * The input of a function that refuses a field it does not take, at any depth, by its path
 * (`guests[1].role`). A struct alone drops it in silence, and the call would do something else than
 * its caller was told. A part whose fields are the service's own is open: `Schema.Json`, or a record.
 */
export const takesOnly = <I>(struct: Schema.Codec<I, unknown>) => {
  const { codec, sent, untaken } = taking(struct);
  return sent((call) => {
    const paths = untaken(call).slice(0, MOST_NAMED).map(withoutWords);
    return paths.length === 0 || `it takes no field ${paths.join(", ")}`;
  }).pipe(
    Schema.decodeTo(codec, SchemaTransformation.passthrough({ strict: false }))
  );
};

/** On a call to describe: the first field of it that the function does not take. */
const UNTAKEN = Symbol("a field the function does not take");
const hasUntaken = Schema.is(Schema.Struct({ [UNTAKEN]: Schema.String }));

/**
 * The input of a function that asks the person, and the line they read. The input refuses, before
 * anyone is asked, a field the function does not take (as `takesOnly`), what `wrong` says no
 * approval helps, and a call whose line cannot show the person all of it. The gate can ask for the
 * line of such a call too, so `described`, the input of the describe function, takes it, and `line`
 * then says that it will be refused, and why:
 *
 * ```ts
 * const invite = asked(Schema.Struct({ … }), inviteLine);
 * export const inviteGuest = defineFunction({ …, input: invite.input });
 * export const describeInvite = describeContract({ ...inviteGuest, input: invite.described });
 * implementDescription(describeInvite, invite.line);
 * ```
 *
 * `wrong` answers with words of the worker's own, never the caller's: the failure repeats them, and
 * a failure is kept in traces.
 */
export const asked = <I extends object, const W extends string = never>(
  struct: Schema.Codec<I, unknown>,
  lineOf: LineOf<I>,
  wrong?: (input: I) => (W & Literal<W>) | undefined
) => {
  const { codec, sent, untaken } = taking(struct);
  return {
    described: sent(() => true).pipe(
      Schema.decodeTo(Schema.declare(Schema.is(Schema.toType(struct))), {
        decode: SchemaGetter.transformEffect((call: Json) =>
          Schema.decodeUnknownEffect(codec)(call).pipe(
            Effect.map((input) => {
              const [path] = untaken(call);
              return path === undefined
                ? input
                : { ...input, [UNTAKEN]: written(path) };
            }),
            Effect.mapError(({ issue }) => issue)
          )
        ),
        encode: SchemaGetter.transformEffect((input: I) =>
          Schema.encodeEffect(codec)(input).pipe(
            Effect.map(jsonSent),
            Effect.mapError(({ issue }) => issue)
          )
        ),
      })
    ),
    input: takesOnly(struct).check(
      Schema.makeFilter(
        (input: I) =>
          wrong?.(input) ??
          (lineOf(input) !== undefined ||
            `the person could not read all of what it does in the ${SHOWN} characters they are shown: do less in one call, or let them do it themselves`)
      )
    ),
    line: (input: I): string => {
      if (hasUntaken(input)) {
        return `${REFUSED}it takes no field ${started(input[UNTAKEN], 60)}`;
      }
      const why = wrong?.(input);
      return why === undefined
        ? (lineOf(input) ?? `${REFUSED}it is too much to show you whole`)
        : clipped(`${REFUSED}${why}`);
    },
  };
};
