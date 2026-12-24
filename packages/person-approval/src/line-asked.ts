// What a function takes, held to what its caller sent and to what the person reads. A struct drops
// a field it does not know in silence, and something else happens than the caller, and the person,
// were told: here such a call is refused, by the field's path.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SchemaAST from "effect/SchemaAST";
import * as SchemaGetter from "effect/SchemaGetter";

import { REFUSES_UNTAKEN, written } from "./line-schema.ts";
import type { Path } from "./line-schema.ts";
import { taking } from "./line-taking.ts";
import type { Json } from "./line-taking.ts";
import { SHOWN, shown, started } from "./line-words.ts";
import type { Literal, Said } from "./line-words.ts";

/** The line of a call, from its input. */
export type LineOf<I> = (input: I) => Said;

/** How the line of a call begins that is refused whatever the person answers; why follows. */
export const REFUSED = "This will be refused: ";

const jsonSent = Schema.decodeUnknownSync(Schema.Json);

/** A name a field could have, or a place in a list. */
const NAME = /^(?:[A-Za-z_]\w{0,39}|\[\d+\])$/u;

/** The same for a failure, which is kept in traces: any other name could be a person's words. */
const withoutWords = (path: Path) =>
  written(path.map((name) => (NAME.test(name) ? name : "…")));

/** Most fields a failure names. */
const MOST_NAMED = 5;

/**
 * The input of a function that refuses a field it does not take, at any depth, by its path
 * (`guests[1].role`). A struct alone drops it in silence, and the call would do something else than
 * its caller was told; a struct without fields takes none. A part whose fields are the service's own
 * is open: `Schema.Json`, or a record. Throws where a schema leaves open which fields a call may have.
 */
export const takesOnly = <I>(struct: Schema.Codec<I, unknown>) => {
  const { codec, sent, untaken } = taking(struct);
  return sent((call) => {
    const named = untaken(call).slice(0, MOST_NAMED).map(withoutWords);
    return named.length === 0 || `it takes no field ${named.join(", ")}`;
  }).pipe(Schema.decodeTo(codec, REFUSES_UNTAKEN));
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
  (ast.checks ?? []).map(({ annotations }) => annotations?.[LINE]).find(isLine);

/** Why a call to describe will be refused for its fields, beside its input as it was read. */
const refusedFor = new WeakMap<object, string>();

/** A reason in the worker's own words, which says something. */
type Reason<W extends string> = W extends "" ? never : Literal<W>;

/** The worker's own words, cut to what the gate shows. */
const clipped = (words: string) =>
  words.length <= SHOWN ? words : `${words.slice(0, SHOWN - 1)}…`;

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
  wrong?: (input: I) => (W & Reason<W>) | undefined
) => {
  const { codec, sent, untaken } = taking(struct);
  const read = (input: I): string => {
    const why = refusedFor.get(input) ?? wrong?.(input);
    return why === undefined
      ? (shown(lineOf(input)) ?? `${REFUSED}it is too much to show you whole`)
      : clipped(`${REFUSED}${why}`);
  };
  return {
    described: sent(() => true).pipe(
      Schema.decodeTo(Schema.declare(Schema.is(Schema.toType(struct))), {
        decode: SchemaGetter.transformEffect((call: Json) =>
          Schema.decodeUnknownEffect(codec)(call).pipe(
            Effect.tap((input) =>
              Effect.sync(() => {
                const [path] = untaken(call);
                if (path !== undefined) {
                  refusedFor.set(
                    input,
                    `it takes no field ${started(written(path), 60)}`
                  );
                }
              })
            ),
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
          (shown(lineOf(input)) !== undefined ||
            `the person could not read all of what it does in the ${SHOWN} characters they are shown: do less in one call, or let them do it themselves`),
        { [LINE]: read }
      )
    ),
    line: read,
  };
};
