// The names a call carries beside its ids. An id says nothing to the person asked, so a function
// that asks takes, under `names`, what the things it names are called now. The person reads those;
// once they approved, and before anything is sent, each is read from Atlassian and the call is
// refused when one differs or cannot be read. A failure says which name, never what either read:
// failures end up in traces.
import { Effect, Equal, Option, Predicate, Schema } from "effect";

import { textAt, textsAt } from "./given.ts";
import type { Given } from "./given.ts";
import { quoted } from "./words.ts";

/** What the person approved names a thing otherwise than Atlassian does now, or it cannot be read. */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    reason: Schema.Literals([
      "reads_otherwise",
      "rest_unreadable",
      "unreadable",
    ]),
    instead: Schema.optionalKey(
      Schema.String.annotate({
        description: "What does it where Atlassian does not say.",
      })
    ),
    what: Schema.String.annotate({
      description:
        "Which of the call's names, such as names.issue; before for what the change replaces; for rest_unreadable, what of the thing.",
    }),
    which: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Which one of several, where the worker says so: an issue by its key.",
      })
    ),
  }
) {
  override get message() {
    const instead =
      this.instead === undefined ? "" : ` Instead: ${this.instead}.`;
    if (this.reason === "rest_unreadable") {
      return `Nothing was changed: ${this.what} cannot be sent back as it is now, and Atlassian may empty what a change leaves out.${instead}`;
    }
    if (this.what === BEFORE) {
      return this.reason === "unreadable"
        ? `Nothing was changed: Atlassian did not say what is there now, which the change replaces.${instead}`
        : "Nothing was changed: what is there was changed by somebody meanwhile. Read it again and ask with that.";
    }
    const what =
      this.which === undefined ? this.what : `${this.what} for ${this.which}`;
    return this.reason === "unreadable"
      ? `Nothing was changed: Atlassian did not say what ${what} is called, so it cannot be held to what the person approved.${instead}`
      : `Nothing was changed: ${what} is not what it is called now. Read it again and ask with that.`;
  }
}

/** What failures say of a request that may have taken effect: true of a change, not of a look. */
const MAY_HAVE_RUN = ["AnswerTooLarge", "UnexpectedAnswer"];

/**
 * A look before a change; none when its answer cannot be read. The service's failure for that says
 * that the request may have taken effect, and whoever reads it would look for a change nobody made.
 */
export const looked = <A, F, R>(look: Effect.Effect<A, F, R>) =>
  look.pipe(
    Effect.map(Option.some),
    Effect.catchIf(
      (failure) => MAY_HAVE_RUN.some((tag) => Predicate.isTagged(failure, tag)),
      () => Effect.succeed(Option.none<A>())
    )
  );

/** What `NotWhatWasApproved` names when it is not a name but what the change replaces. */
export const BEFORE = "before";

/**
 * The same for a function that asks, which fails when it cannot be read: `what` is the name it is
 * for, or what the change replaces.
 */
export const readable = <A, F, R>(
  look: Effect.Effect<A, F, R>,
  what: string = BEFORE
) =>
  looked(look).pipe(
    Effect.flatMap((there) =>
      Option.isNone(there)
        ? Effect.fail(new NotWhatWasApproved({ reason: "unreadable", what }))
        : Effect.succeed(there.value)
    )
  );

/**
 * Fails unless the same would go back by what was read before and after the names were held: one
 * change there and back between the reads would otherwise be neither what the person approved nor
 * what is there.
 */
export const unchanged = <A>(there: A, again: A) =>
  Equal.equals(there, again)
    ? Effect.void
    : Effect.fail(
        new NotWhatWasApproved({ reason: "reads_otherwise", what: BEFORE })
      );

/** One of a call's names: what it is, how many the call needs, and how to read it now. */
export interface Name<S, F, R> {
  readonly description: string;
  /**
   * The fields that hold the ids of what it names; none when no field does (who is in a role now).
   * The person reads the name in their place, so a test holds the line to the name. Only the
   * thing's own name stands for its id: what several can share (the status a transition leads to,
   * whose a comment is) names none here, and the line shows the id too.
   */
  readonly of: readonly string[];
  /** What does it instead, for the failure of a call whose name Atlassian does not say. */
  readonly instead?: string | undefined;
  /** Whether it is a list of names. */
  readonly many: boolean;
  /**
   * How many the call needs: none when what it names is not part of this call; undefined when only
   * Atlassian knows, and then the list may be in any order.
   */
  readonly needs: (given: Given) => number | undefined;
  /** What it has to say, where the call itself tells: a refusal then has the very words. */
  readonly wants?: (given: Given) => readonly string[];
  /**
   * What each of several is for, in the order of the call, such as an issue's key: a failure says it, so
   * nothing of what stands there.
   */
  readonly places?: ((given: Given) => readonly string[]) | undefined;
  /**
   * What it is called now, in the order of the call; undefined when that cannot be read, which is
   * not the same as an empty list: nobody is in that role. So is one of several that cannot be.
   */
  readonly read: (
    given: Given,
    at: S
  ) => Effect.Effect<readonly (string | undefined)[] | undefined, F, R>;
}
export type Names<S, F, R> = Readonly<Record<string, Name<S, F, R>>>;

/** One name, such as an issue's title. `when` says which calls have it; every one unless given. */
export const one = <S, F, R>(name: {
  readonly description: string;
  readonly of: readonly string[];
  readonly instead?: string | undefined;
  readonly when?: ((given: Given) => boolean) | undefined;
  readonly read: (
    given: Given,
    at: S
  ) => Effect.Effect<string | undefined, F, R>;
}): Name<S, F, R> => ({
  description: name.description,
  instead: name.instead,
  many: false,
  of: name.of,
  needs: (given) => (name.when?.(given) === false ? 0 : 1),
  read: (given, at) =>
    name
      .read(given, at)
      .pipe(Effect.map((found) => (found === undefined ? undefined : [found]))),
});

/**
 * Several names, in the order of the call: `count` says how many. Without it only Atlassian knows
 * (everyone in a role now), and the list may be in any order.
 */
export const several = <S, F, R>(name: {
  readonly description: string;
  readonly of: readonly string[];
  readonly instead?: string | undefined;
  readonly count?: (given: Given) => number | undefined;
  readonly places?: ((given: Given) => readonly string[]) | undefined;
  readonly read: Name<S, F, R>["read"];
}): Name<S, F, R> => ({
  description: name.description,
  instead: name.instead,
  many: true,
  needs: (given) => name.count?.(given),
  of: name.of,
  places: name.places,
  read: name.read,
});

const TEXT = { type: "string" } as const;

/** The `names` field of a contract's input, as JSON Schema. */
export const namesSchema = <S, F, R>(names: Names<S, F, R>) => ({
  // Open, so that one nobody asked for is refused by `namesProblem`, not dropped.
  additionalProperties: true,
  description:
    "What the things this call names are called now. The person reads them when approving, and nothing is changed when one is called otherwise.",
  properties: Object.fromEntries(
    Object.entries(names).map(([key, { description, many }]) => [
      key,
      many
        ? { description, items: TEXT, type: "array" }
        : { description, ...TEXT },
    ])
  ),
  type: "object",
});

/** The names `given` carries under `key`, a single one as a list of one. */
export const namesGiven = (given: Given, key: string): readonly string[] => {
  const single = textAt(given, "names", key);
  return single === undefined ? textsAt(given, "names", key) : [single];
};

const same = (
  these: readonly string[],
  other: readonly (string | undefined)[]
) =>
  these.length === other.length &&
  these.every((each, index) => each === other[index]);

/** Which name a call lacks, or has too many of; undefined when it has what it needs. */
export const namesProblem = <S, F, R>(
  names: Names<S, F, R>,
  given: Given
): string | undefined => {
  const { names: carried } = given;
  const stranger = Predicate.isObject(carried)
    ? Object.keys(carried).find((key) => names[key] === undefined)
    : undefined;
  if (stranger !== undefined) {
    return `${quoted(`names.${stranger}`, 60)} is not taken here`;
  }
  for (const [key, name] of Object.entries(names)) {
    const needs = name.needs(given);
    const says = namesGiven(given, key);
    const has = says.length;
    const wanted = name.wants?.(given) ?? says;
    if (wanted.length > 0 && !same(says, wanted)) {
      return `names.${key} has to be ${JSON.stringify(wanted)}: ${name.description}`;
    }
    if (needs !== undefined && has !== needs) {
      const wants = needs === 1 ? "one name" : `${needs} names`;
      return needs === 0
        ? `names.${key} names something this call does not touch`
        : `names.${key} needs ${wants}${name.many ? ", in the order of the call" : ""}`;
    }
  }
  return undefined;
};

/** Fails with NotWhatWasApproved unless every name the call carries is what Atlassian says now. */
export const heldToNames = <S, F, R>(
  names: Names<S, F, R>,
  given: Given,
  at: S
): Effect.Effect<void, F | NotWhatWasApproved, R> =>
  Effect.forEach(
    Object.entries(names).filter(([, name]) => name.needs(given) !== 0),
    ([key, name]) =>
      Effect.gen(function* heldToName() {
        const what = `names.${key}`;
        const needs = name.needs(given);
        const now = Option.getOrUndefined(yield* looked(name.read(given, at)));
        /** Which one of them it is, where the name says so. */
        const placed = (place: number | undefined) => {
          const which =
            place === undefined ? undefined : name.places?.(given)[place];
          return which === undefined ? {} : { which };
        };
        const gap = now?.indexOf(undefined) ?? -1;
        if (
          now === undefined ||
          gap !== -1 ||
          (needs !== undefined && now.length !== needs)
        ) {
          return yield* new NotWhatWasApproved({
            ...(name.instead !== undefined && { instead: name.instead }),
            ...placed(gap === -1 ? undefined : gap),
            reason: "unreadable",
            what,
          });
        }
        const approved = namesGiven(given, key);
        const holds =
          needs === undefined
            ? same(
                approved.toSorted(),
                now.filter((each) => each !== undefined).toSorted()
              )
            : same(approved, now);
        return holds
          ? undefined
          : yield* new NotWhatWasApproved({
              ...placed(
                now.findIndex((each, place) => each !== approved[place])
              ),
              reason: "reads_otherwise",
              what,
            });
      }),
    { discard: true }
  );
