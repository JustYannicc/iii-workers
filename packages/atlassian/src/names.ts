// The names a call carries beside its ids. An id says nothing to the person asked, so a function
// that asks takes, under `names`, what the things it names are called now. The person reads those;
// once they approved, and before anything is sent, each is read from Atlassian and the call is
// refused when one differs or cannot be read. A failure says which name, never what either read:
// failures end up in traces.
import { Effect, Predicate, Schema } from "effect";

import { textAt, textsAt } from "./given.ts";
import type { Given } from "./given.ts";
import { quoted } from "./words.ts";

/** What the person approved names a thing otherwise than Atlassian does now, or it cannot be read. */
export class NotWhatWasApproved extends Schema.TaggedError<NotWhatWasApproved>()(
  "NotWhatWasApproved",
  {
    reason: Schema.Literals(["reads_otherwise", "unreadable"]),
    what: Schema.String.annotate({
      description: "Which of the call's names, such as names.issue.",
    }),
  }
) {
  override get message() {
    return this.reason === "unreadable"
      ? `Nothing was changed: Atlassian did not say what ${this.what} is called, so it cannot be held to what the person approved.`
      : `Nothing was changed: ${this.what} is not what it is called now. Read it again and ask with that.`;
  }
}

/** One of a call's names: what it is, how many the call needs, and how to read it now. */
export interface Name<S, F, R> {
  readonly description: string;
  /**
   * The fields that hold the ids of what it names; none when no field does (who is in a role now).
   * The person reads the name in their place, so a test holds the line to the name.
   */
  readonly of: readonly string[];
  /** Whether it is a list of names. */
  readonly many: boolean;
  /**
   * How many the call needs: none when what it names is not part of this call; undefined when only
   * Atlassian knows, and then the list may be in any order.
   */
  readonly needs: (given: Given) => number | undefined;
  /**
   * What it is called now, in the order of the call; undefined when that cannot be read, which is
   * not the same as an empty list: nobody is in that role.
   */
  readonly read: (
    given: Given,
    at: S
  ) => Effect.Effect<readonly string[] | undefined, F, R>;
}
export type Names<S, F, R> = Readonly<Record<string, Name<S, F, R>>>;

/** One name, such as an issue's title. `when` says which calls have it; every one unless given. */
export const one = <S, F, R>(name: {
  readonly description: string;
  readonly of: readonly string[];
  readonly when?: (given: Given) => boolean;
  readonly read: (
    given: Given,
    at: S
  ) => Effect.Effect<string | undefined, F, R>;
}): Name<S, F, R> => ({
  description: name.description,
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
  readonly count?: (given: Given) => number;
  readonly read: Name<S, F, R>["read"];
}): Name<S, F, R> => ({
  description: name.description,
  many: true,
  needs: (given) => name.count?.(given),
  of: name.of,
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
    const has = namesGiven(given, key).length;
    if (needs !== undefined && has !== needs) {
      const wants = needs === 1 ? "one name" : `${needs} names`;
      return needs === 0
        ? `names.${key} names something this call does not touch`
        : `names.${key} needs ${wants}${name.many ? ", in the order of the call" : ""}`;
    }
  }
  return undefined;
};

const same = (these: readonly string[], other: readonly string[]) =>
  these.length === other.length &&
  these.every((each, index) => each === other[index]);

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
        const now = yield* name.read(given, at);
        if (
          now === undefined ||
          (needs !== undefined && now.length !== needs)
        ) {
          return yield* new NotWhatWasApproved({ reason: "unreadable", what });
        }
        const approved = namesGiven(given, key);
        const holds =
          needs === undefined
            ? same(approved.toSorted(), now.toSorted())
            : same(approved, now);
        return holds
          ? undefined
          : yield* new NotWhatWasApproved({ reason: "reads_otherwise", what });
      }),
    { discard: true }
  );
