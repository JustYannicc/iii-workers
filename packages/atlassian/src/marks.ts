// What each generated write does in a person's name: a worker's marks.ts names every one, a line
// each, for a reader to check against Atlassian's documentation. Nothing is derived from a name or
// a method, and a write without an entry stops the worker, its tests and `pnpm check:worker`.
import { Effect, Predicate } from "effect";
import type { Schema } from "effect";
import { constUndefined } from "effect/Function";

import type { Operation, OperationTable, Refusal } from "./api.ts";
import { textAt, valueAt } from "./given.ts";
import type { Given } from "./given.ts";
import { keptSaid, partedIn } from "./kept-adf.ts";
import { namesGiven, several } from "./names.ts";
import type { Name, Names, NotWhatWasApproved } from "./names.ts";
import { isField, takingProblems } from "./narrow.ts";
import { PEOPLE, peopleIn } from "./people.ts";
import { calledOtherwise } from "./shown-adf.ts";
import type { Show } from "./shows.ts";
import { cannotShow, unshowableField } from "./unshowable.ts";
import { listing, quoted, shownId, whole, wholeList } from "./words.ts";

/** What a line is made of: the call, and the names it carries. */
export interface LineOf<K extends string> {
  readonly given: Given;
  /** How long a text of the person's may be; people and addresses are never shortened. */
  readonly most: number;
  /**
   * Whether the line says how many there are of a list, since their names do not fit: only for a
   * function with `counts`, whose person was shown the whole call.
   */
  readonly counted: boolean;
  /** The one name under `key`; empty when this call has none. */
  readonly name: (key: K) => string;
  /** The several names under `key`. */
  readonly names: (key: K) => readonly string[];
  /** What somebody is called, for a text: it may be cut, and `@Ada` in it need not be a mention. */
  readonly called: (id: string) => string;
  /** The name of somebody the call names by account id, shown whole. */
  readonly person: (id: string) => string;
  /**
   * Somebody who is given something (an issue, a filter, a right), as the line has them:
   * `"Ada" (id …7d4ef5)`. Two people can share a name, and only one of them gets it.
   */
  readonly holder: (id: string) => string;
  /** What stands at a path of the call (`body.name`), as text; empty when it has none. */
  readonly text: (path: string) => string;
}

/** How a function asks: what it takes, the names its call carries, and the line made of them. */
export interface Asking<S, F, R> {
  readonly names: Names<S, F, R>;
  /** Every field it takes. Each shows in the line; anything else is refused. */
  readonly takes: readonly string[];
  readonly line: (given: Given, most: number, counted?: boolean) => Line;
  /** Whether its line may count names that do not fit, so that each call has to be shown whole. */
  readonly counts: boolean;
  /** What to do about a call that no line can show. */
  readonly tooMuch: (given: Given) => string;
  /** Why the call is refused whatever its names say; undefined when one of them may be what is wrong. */
  readonly unshowable: (given: Given) => string | undefined;
}

/** What tells the person that the line is not all of it. */
const MORE = "More: open the whole call";

/** A line, or why the call has none and is refused. */
export type Line = { readonly says: string } | { readonly refused: string };
/** How much of a name a refusal repeats: it is the caller's word. */
const MOST_OF_A_NAME = 60;

/**
 * How a function asks, for a worker's own site, failures and services:
 * `const asks = asking<Site, Failure, R>({ people })`, then `asks({ … })` per function. `people`
 * reads what the people of a call are called, in the order of the ids it is given. `mentions`
 * answers the account ids of those a call mentions in texts only the worker can read, or undefined
 * when it cannot tell, which refuses the call; the call comes without its names, account and site.
 */
export const asking =
  <S, F, R>(reads: {
    readonly people: (
      ids: readonly string[],
      at: S
    ) => Effect.Effect<readonly string[] | undefined, F, R>;
    readonly mentions?: (call: Given) => readonly string[] | undefined;
    /**
     * What an account that stands for many is called, by its id; undefined for anybody else.
     * Whatever Atlassian answers for it, nobody looks it up, and a line that counts still says it in
     * these words.
     */
    readonly standsForMany?: (id: string) => string | undefined;
    /**
     * Where `people` answers the account id of somebody Atlassian gives no name for: what the
     * description says of it, and why a call that gives them something is refused, since nobody can
     * tell by an id whom that lets in.
     */
    readonly nameless?: { readonly said: string; readonly refused: string };
  }) =>
  <K extends string = never>(how: {
    /** What the things it names by id are called; people are looked up by themselves. */
    readonly names?: Readonly<Record<K, Name<S, F, R>>>;
    /** Fields that hold an account id under another name than `accountId`. */
    readonly people?: readonly string[];
    /** What the call does. */
    readonly says: (call: LineOf<K>) => string;
    /** The fields `says` shows, and no other: a test holds each to it. */
    readonly said: readonly string[];
    /**
     * Whether its line may say how many instead of whom, where the names do not fit. For a call
     * that cannot be made smaller, such as a list that is replaced as a whole. Every call of the
     * function then runs only when the person was shown the whole call, one that fits too.
     */
    readonly counts?: boolean;
    /** What to do about a call that no line can show, when that is not to do less at once. */
    readonly tooMuch?: string | ((given: Given) => string | undefined);
    /**
     * Whether the call gives nothing to somebody it names by account id: they lose something, or
     * keep what they have. Only they may stand in the line by their id alone (`nameless` above).
     */
    readonly givesNothing?: (given: Given, id: string) => boolean;
    /** Every other field it takes, and how it shows after that. */
    readonly also?: Readonly<Record<string, Show>>;
    /**
     * Fields of `also` that hold a formatted text in place of the one there is. What no line can
     * show of it, such as a picture, does not refuse the call: `names.kept` says it, the line has
     * that whole, and the handler has to hold it to what stands there (`partedIn`).
     */
    readonly stays?: readonly string[];
  }): Asking<S, F, R> => {
    const also = Object.entries(how.also ?? {});
    const named: Names<S, F, R> = how.names ?? {};
    const stays = how.stays ?? [];
    /** What stays of a call's texts, by kind and number. */
    const keptOf = (given: Given) =>
      keptSaid(
        stays.flatMap((field) => partedIn(valueAt(given, field) ?? null).kept)
      );
    /** The call with a sign for all that stays: nobody is shown it, so nobody in it is looked up. */
    const shownOf = (given: Given): Given =>
      Object.fromEntries(
        Object.entries(given).map(([field, value]) => [
          field,
          stays.includes(field) ? partedIn(value).shown : value,
        ])
      );
    const many = reads.standsForMany ?? constUndefined;
    const allOf = (given: Given) =>
      peopleIn(shownOf(given), how.people ?? [], reads.mentions);
    /** Those with a name of their own, which is looked up. */
    const everyone = (given: Given) =>
      allOf(given)?.filter((id) => many(id) === undefined);
    return {
      counts: how.counts ?? false,
      line: (given, most, counted = false) => {
        const ids = everyone(given);
        if (ids === undefined) {
          return { refused: "nobody can tell whom it mentions" };
        }
        const people = namesGiven(given, "people");
        const shown = new Set<string>();
        let isCounted = true;
        let byIdAlone: string | undefined;
        const called = (id: string) => {
          const words = many(id);
          if (words !== undefined) {
            return words;
          }
          const at = ids.indexOf(id);
          isCounted &&= at !== -1;
          return people[at] ?? id;
        };
        const person = (id: string) => {
          shown.add(id);
          // A field the call leaves out names nobody.
          return id === "" ? "" : called(id);
        };
        const call: LineOf<string> = {
          called,
          counted,
          given,
          // One that stands for many is told by its words alone: there is no other of that name.
          holder: (id) => {
            const name = person(id);
            if (many(id) !== undefined) {
              return name;
            }
            byIdAlone ??=
              name === id && how.givesNothing?.(given, id) !== true
                ? reads.nameless?.refused
                : undefined;
            return `${whole(name)} (id ${shownId(id)})`;
          },
          most,
          name: (key) => namesGiven(given, key)[0] ?? "",
          names: (key) => namesGiven(given, key),
          person,
          text: (path) => textAt(given, ...path.split(".")) ?? "",
        };
        const kept = keptOf(given);
        const parts = kept.length === 0 ? [] : [`keeping ${kept.join(" + ")}`];
        const seen = shownOf(given);
        for (const [path, show] of also) {
          const value = valueAt(seen, ...path.split("."));
          const part = value === undefined ? "" : show(value, call);
          if (part === undefined) {
            const other =
              value !== undefined && stays.includes(path)
                ? calledOtherwise(value, called)
                : undefined;
            return {
              refused:
                other === undefined
                  ? cannotShow(path)
                  : `${path} calls somebody ${quoted(other, MOST_OF_A_NAME)}, who has another name now: leave out the text of that mention`,
            };
          }
          parts.push(part);
        }
        const rest = listing(...parts.filter((part) => part !== ""));
        const does = how.says(call);
        const says = rest === "" ? does : `${does}: ${rest}`;
        // Whoever only stands in a text is named here. Told by their ids: another text of the
        // line can read like a name, and two people can share one.
        const unnamed = ids.filter((id) => !shown.has(id)).map(called);
        // Whoever was not counted has no name here, is looked up by nobody, and may stand past the cut.
        if (!isCounted) {
          return { refused: "it names somebody whose name was not looked up" };
        }
        if (byIdAlone !== undefined) {
          return { refused: byIdAlone };
        }
        const isNumber = counted && unnamed.length > 0;
        const some = unnamed.length === 1 ? "person" : "people";
        const who = listing(
          ...(allOf(given) ?? [])
            .filter((id) => many(id) !== undefined && !shown.has(id))
            .map(called),
          isNumber
            ? `${unnamed.length} ${some}`
            : wholeList(unnamed) || undefined
        );
        return {
          says: `${says}${who === "" ? "" : `. It names ${who}`}${counted ? `. ${MORE}` : ""}`,
        };
      },
      names: {
        ...named,
        ...(stays.length > 0 && {
          kept: {
            ...several<S, F, R>({
              description: `What of ${stays.join(" or ")} no line can show and stays exactly as it is there, by kind and number, as in: 2 pictures or files; left out when there is nothing.`,
              of: [],
              // The handler holds the parts themselves to what stands there, which is more.
              read: (given) => Effect.succeed(keptOf(given)),
            }),
            needs: (given: Given) => keptOf(given).length,
            wants: keptOf,
          },
        }),
        people: several({
          count: (given) => everyone(given)?.length,
          description: `Everyone the call names by account id, by their name at Atlassian, each once; left out when it names nobody.${reads.nameless === undefined ? "" : ` ${reads.nameless.said}`}`,
          of: [...(how.people ?? []), PEOPLE],
          read: (given, at) => {
            const ids = everyone(given);
            return ids === undefined ? Effect.undefined : reads.people(ids, at);
          },
        }),
      },
      takes: [...how.said, ...also.map(([path]) => path)],
      tooMuch: (given) => {
        const { tooMuch } = how;
        const says = Predicate.isFunction(tooMuch) ? tooMuch(given) : tooMuch;
        return says ?? "do less at once";
      },
      unshowable: (given) => {
        const field = unshowableField(
          shownOf(given),
          also,
          how.counts ?? false
        );
        return field === undefined ? undefined : cannotShow(field);
      },
    };
  };

interface Marked {
  /** Why it has this mark, in one sentence. */
  readonly why: string;
}

/** What a function that acts leaves out, and what it hands back. */
export interface Acts<S, F, R> {
  /**
   * What it replaces, read just before it, so that whoever asked can put it back. The function
   * then answers `{ answer, before }`; what cannot be read refuses the call.
   */
  readonly before?: (given: Given, at: S) => Effect.Effect<Schema.Json, F, R>;
  /** What a caller has to know beyond Atlassian's summary, in one sentence of the description. */
  readonly note?: string;
  /** Fields left out on purpose, each with why; the contract's description says it. */
  readonly without?: Readonly<Record<string, string>>;
  /** What to use for any other field it does not take, for the refusal that names one. */
  readonly others?: string;
  /** Why a call is refused, unsent, for what it says; undefined when it is not. */
  readonly refusedFor?: (given: Given) => string | undefined;
}

/** The person's own things, which nobody else is told of. */
interface Keeps {
  readonly mark: "nobody_else";
  /**
   * Why nothing is lost for good, in one sentence, for a write whose name sounds as if something
   * were (`…::remove-preference`). One that has no such sentence is `deletes_for_good`.
   */
  readonly keeps?: string;
}

/** It runs: the person's own things. */
interface Runs<S, F, R> extends Acts<S, F, R>, Marked, Keeps {
  /** Fixed choices a refusal can list beside the fields in the schema. */
  readonly inputNames?: () => Iterable<string>;
  /** Every field it takes; anything else is refused. */
  readonly takes: readonly string[];
}
/** It asks, by its line: it reaches others, or takes from the person what they cannot get back. */
export interface Asks<S, F, R> extends Acts<S, F, R>, Marked {
  readonly mark: "deletes_for_good" | "sends";
  readonly asks: Asking<S, F, R>;
  /**
   * The call to send, for an operation that empties what a call leaves out: `given` over what is
   * there, `now`, as `before` read it. Undefined when that cannot be told, or the
   * failure that says what of it cannot, and nothing is changed.
   * The line says that the rest stays.
   */
  readonly filled?: (
    given: Given,
    now: Schema.Json
  ) => Given | NotWhatWasApproved | undefined;
}
/** It always refuses: `mark` is what it would be, `refuses` why, `route` what would let it. */
type Refuses = Marked & {
  readonly refuses: string;
  readonly route: string;
} & (Keeps | { readonly mark: "administers" | "deletes_for_good" | "sends" });

export type Mark<S, F, R> = Asks<S, F, R> | Refuses | Runs<S, F, R>;

/** The fields a function that acts takes. */
export const takenBy = <S, F, R>(mark: Asks<S, F, R> | Runs<S, F, R>) =>
  "asks" in mark ? mark.asks.takes : mark.takes;

/** Every write of a worker's tables, by `<segment>::<operation>` (`api::add-comment`). */
export type Marks<S, F, R> = Readonly<Record<string, Mark<S, F, R>>>;

/** An operation's key in the marks. */
export const markKey = (table: OperationTable, operation: Operation) =>
  `${table.segment}::${operation.name}`;

/** The writes of `tables`, in order, each by its key. */
export const writesOf = (tables: readonly OperationTable[]) =>
  tables.flatMap((table) =>
    table.operations
      .filter((operation) => operation.effect === "write")
      .map((operation) => ({
        key: markKey(table, operation),
        operation,
        table,
      }))
  );

/**
 * What is wrong with `marks`: a write without an entry, an entry for no write, one that says it
 * acts though it is never sent, and one that leaves out a field the operation does not have.
 */
export const marksProblems = <S, F, R>(
  tables: readonly OperationTable[],
  marks: Marks<S, F, R>,
  never: (table: OperationTable, operation: Operation) => Refusal | undefined
): string[] => {
  const writes = writesOf(tables);
  const known = new Set(writes.map(({ key }) => key));
  return [
    ...writes.flatMap(({ key, operation, table }) => {
      const mark = marks[key];
      if (mark === undefined) {
        return [
          `${key} (${operation.method} ${operation.path}) has no entry. Read what it does in Atlassian's documentation and mark it`,
        ];
      }
      if ("refuses" in mark) {
        return [];
      }
      const refusal = never(table, operation);
      const taken = takenBy(mark);
      const { input } = operation;
      return [
        ...(refusal === undefined
          ? []
          : [
              `${key} is never sent, so its entry has to say refuses: ${refusal.reason}`,
            ]),
        ...takingProblems(table, input, taken).map(
          (problem) => `${key} ${problem}`
        ),
        ...("filled" in mark && mark.before === undefined
          ? [
              `${key} cannot fill in what is there without before, which reads it`,
            ]
          : []),
        ...Object.keys(mark.without ?? {}).flatMap((field) =>
          isField(table, input, field) && !taken.includes(field)
            ? []
            : [`${key} cannot leave out ${field}: it takes it, or has none`]
        ),
      ];
    }),
    ...Object.keys(marks).flatMap((key) =>
      known.has(key) ? [] : [`${key} is no write of Atlassian's documents`]
    ),
  ];
};
