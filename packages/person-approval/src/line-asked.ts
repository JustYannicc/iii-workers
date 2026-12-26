// What a function takes, held to what its caller sent and to what the person reads. A struct drops
// a field it does not know in silence, and something else happens than the caller, and the person,
// were told: here such a call is refused, by the field's path.
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type * as SchemaAST from "effect/SchemaAST";
import * as SchemaGetter from "effect/SchemaGetter";
import type { WireSchema } from "iii-effect/contract";

import { CAN_LEAVE_OUT, lineBy, madeAs } from "./line-made.ts";
import type { AnyCall } from "./line-made.ts";
import { DESCRIBES, REFUSES_UNTAKEN, written } from "./line-schema.ts";
import type { Path } from "./line-schema.ts";
import { taking } from "./line-taking.ts";
import type { Json, Taking } from "./line-taking.ts";
import { hasTotals, readOf } from "./line-totals.ts";
import type { ElseTotals } from "./line-totals.ts";
import { SHOWN, started } from "./line-words.ts";
import type { Literal, Said } from "./line-words.ts";
import { hasStray, opensBy, strayIn } from "./stray-said.ts";
import type { Stray } from "./stray-said.ts";

/** The line of a call, from its input. */
export type LineOf<I> = (input: I) => Said;

/** How the line of a call begins that is refused whatever the person answers; why follows. */
export const REFUSED = "This will be refused: ";

const jsonSent = Schema.decodeUnknownSync(Schema.Json);

/** A name a field could have, or a place in a list. */
const NAME = /^(?:[A-Za-z_]\w{0,39}|\[\d+\])$/u;

/** A path for a failure, which is kept in traces: any name that is none a field has could be a person's words. */
export const withoutWords = (path: Path) =>
  written(path.map((name) => (NAME.test(name) ? name : "…")));

/** Most fields a failure names. */
const MOST_NAMED = 5;
/** Said of a call with fields its function does not take: in its failure, and to who made the call. */
const untakenSaid = (paths: readonly Path[]) =>
  `it takes no field ${paths.slice(0, MOST_NAMED).map(withoutWords).join(", ")}`;

/**
 * What a describe function reads a call with: as `input` does, but for the fields it does not take. Those
 * refuse the call whatever the person says, which is remembered of the call as it was read, and then what
 * the worker's own checks say of it no longer counts. It is read once, as the function reads it: a second
 * reading of what came out could take another member of a union, and leave out what the function keeps.
 */
const describing = <I>(
  input: WireSchema<I>,
  { codec, sent, untaken }: Taking<unknown>,
  { isInLine }: Pick<Stray, "isInLine">
) => {
  const type = Schema.toType(input);
  const isType = Schema.is(type);
  const isRead = (read: unknown): read is I =>
    isType(read) || (Predicate.isObject(read) && strayIn(read) !== undefined);
  const describes = SchemaGetter.transformEffect((call: Json) =>
    Schema.decodeUnknownEffect(codec)(call).pipe(
      Effect.flatMap((read) => {
        const paths = untaken(call);
        const [path] = paths;
        if (path !== undefined && Predicate.isObject(read)) {
          hasStray(read, {
            isInLine,
            read: `it takes no field ${started(written(path), 60)}`,
            told: untakenSaid(paths),
          });
        }
        // Where a check refuses it, the second reading says why.
        return isRead(read)
          ? Effect.succeed(read)
          : Schema.decodeUnknownEffect(type)(read);
      }),
      Effect.mapError(({ issue }) => issue)
    )
  );
  DESCRIBES.add(describes);
  return sent(() => true).pipe(
    Schema.decodeTo(Schema.declare(isRead), {
      decode: describes,
      encode: SchemaGetter.transformEffect((read: I) =>
        Schema.encodeEffect(Schema.toCodecJson(input))(read).pipe(
          Effect.map(jsonSent),
          Effect.mapError(({ issue }) => issue)
        )
      ),
    })
  );
};

/** What reads a call and refuses one with a field too many. */
const closed = <I>({ codec, sent, untaken }: Taking<I>) =>
  sent((call) => {
    const paths = untaken(call);
    return paths.length === 0 || untakenSaid(paths);
  }).pipe(Schema.decodeTo(codec, REFUSES_UNTAKEN));

/**
 * The input of a function that refuses a field it does not take, at any depth, by its path
 * (`guests[1].role`). A struct alone drops it in silence, and the call would do something else than
 * its caller was told; a struct without fields takes none. A part whose fields are the service's own
 * is open: `Schema.Json`, or a record. Throws where a schema leaves open which fields a call may have.
 */
export const takesOnly = <I>(struct: Schema.Codec<I, unknown>) => {
  const takes = taking(struct);
  const input = closed(takes);
  opensBy(input, (one) => describing(one, takes, { isInLine: false }));
  return input;
};

/** Where the input of `asked` holds the line that its calls are held to. */
const LINE = "person-approval/line";
/** What `asked` takes calls as, whichever function it is for. */
type AnyInput = Parameters<typeof asked>[0]["Type"];
type LineHeld = (input: AnyInput) => string;
const isLine = Schema.is(
  Schema.declare((given): given is LineHeld => typeof given === "function")
);

/** The line that a function's input holds its calls to; undefined unless `asked` made the input. */
export const lineHeldTo = (ast: SchemaAST.AST) =>
  (ast.checks ?? [])
    .map(({ annotations }) => annotations?.[LINE])
    .findLast(isLine);

/** A reason in the worker's own words, which says something. */
type Reason<W extends string> = W extends "" ? never : Literal<W>;

/** The worker's own words, cut to what the gate shows. */
const clipped = (words: string) =>
  words.length <= SHOWN ? words : `${words.slice(0, SHOWN - 1)}…`;

/** What the person reads of a call with a field too many, where the line of its function does not say it. */
export const strayLine = (input: AnyCall) => {
  const stray = strayIn(input);
  return stray === undefined || stray.isInLine
    ? undefined
    : clipped(`${REFUSED}${stray.read}`);
};

/** What refuses a call that no approval helps, in the worker's own words. */
type Wrong<I, W extends string> = (input: I) => (W & Reason<W>) | undefined;

/** Said to the person of a call that no line can show, unless the function says what to do. */
const TOO_MUCH = "it is too much to show you whole";

const askedFor = <I extends object, const W extends string>(
  struct: Schema.Codec<I, unknown>,
  lineOf: (input: I) => ElseTotals | Said,
  wrong: Wrong<I, W> | undefined,
  { canLeave, tooMuch = TOO_MUCH }: { canLeave: boolean; tooMuch?: string }
) => {
  const textOf = (input: I) => {
    const says = lineOf(input);
    if (hasTotals(says) && !canLeave) {
      throw new Error(
        "a line with elseTotals(…) can leave names out, which its contract has to say. Fix: askedWithTotals(<its struct>, <its line>) in place of asked"
      );
    }
    return readOf(says);
  };
  /** What refuses a call whatever the person says, once it has no field too many. */
  const whyNot = (input: I): string | undefined =>
    wrong?.(input) ??
    (textOf(input) === undefined
      ? `the person could not read all of what it does in the ${SHOWN} characters they are shown: ${tooMuch === TOO_MUCH ? "do less in one call, or let them do it themselves" : tooMuch}`
      : undefined);
  const takes = taking(struct);
  const isCall = Schema.is(Schema.toType(struct));
  const by = {};
  const read = lineBy(by, (input: I): string => {
    const why = strayIn(input)?.read ?? wrong?.(input);
    return why === undefined
      ? (textOf(input) ?? clipped(`${REFUSED}${tooMuch}`))
      : clipped(`${REFUSED}${why}`);
  });
  return {
    described: describing(struct, takes, { isInLine: true }).pipe(
      Schema.check(
        Schema.makeFilter(() => true, {
          ...madeAs({
            as: "described",
            by,
            whyNot: (input) => (isCall(input) ? whyNot(input) : undefined),
          }),
          [CAN_LEAVE_OUT]: canLeave,
        })
      )
    ),
    input: closed(takes).check(
      Schema.makeFilter((input: I) => whyNot(input) ?? true, {
        ...madeAs({ as: "input", by }),
        [CAN_LEAVE_OUT]: canLeave,
        [LINE]: read,
      })
    ),
    line: read,
  };
};

/**
 * The input of a function that asks the person, and the line they read. The input refuses a field
 * the function does not take (as `takesOnly`), what `wrong` says no approval helps, and a call whose
 * line cannot show the person all of it. The gate can ask for the line of such a call too, so
 * `described`, the input of the describe function, takes it, and `line` then says that it will be
 * refused, and why:
 *
 * ```ts
 * const invite = asked(Schema.Struct({ … }), inviteLine);
 * export const inviteGuest = defineFunction({ …, input: invite.input });
 * export const describeInvite = describeContract({ ...inviteGuest, input: invite.described });
 * implementDescription(describeInvite, invite.line);
 * ```
 *
 * `wrong` answers with words of the worker's own, never the caller's: the failure repeats them, and
 * a failure is kept in traces. `tooMuch` says, in such words too, what to do about a call that has no
 * room: `"name fewer people"`.
 */
export const asked = <
  I extends object,
  const W extends string = never,
  const T extends string = never,
>(
  struct: Schema.Codec<I, unknown>,
  lineOf: LineOf<I>,
  wrong?: Wrong<I, W>,
  tooMuch?: T & Reason<T>
) =>
  askedFor(struct, lineOf, wrong, {
    canLeave: false,
    ...(tooMuch !== undefined && { tooMuch }),
  });

/**
 * The same for a function whose calls can name more than fits: `lineOf` answers with `elseTotals`, and
 * where its full line has no room, the person reads the totals. Since such a line can leave names out,
 * every call of the function runs only on an allow by someone who was shown the whole call, one that
 * fits too. The input tells `requirePersonApproval` so.
 *
 * `tooMuch` says, in words of the worker's own, what to do about a call that has no room even so:
 * `"name fewer people"`.
 */
export const askedWithTotals = <
  I extends object,
  const W extends string = never,
  const T extends string = never,
>(
  struct: Schema.Codec<I, unknown>,
  lineOf: (input: I) => ElseTotals | Said,
  wrong?: Wrong<I, W>,
  tooMuch?: T & Reason<T>
) =>
  askedFor(struct, lineOf, wrong, {
    canLeave: true,
    ...(tooMuch !== undefined && { tooMuch }),
  });
