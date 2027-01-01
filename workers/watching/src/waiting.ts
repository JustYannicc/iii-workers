// Everything that waits, each thing once: what is kept here (later-store.ts), and what stands on
// the services' own Watch Later and watchlists, read as they are now and never copied.
import { Effect, Result, Schema } from "effect";
import type { Types } from "effect";
import { SqlClient } from "effect/sql";
import { call } from "iii-effect";

import { together, withIdsOf } from "./by-thing.ts";
import type { Together } from "./by-thing.ts";
import type { Waiting } from "./contracts.ts";
import { asProblem, fanOut, incompleteProblems, sourceKey } from "./fan-out.ts";
import { readPlays } from "./finished.ts";
import type { Plays } from "./finished.ts";
import {
  earlier,
  readBoth,
  readKept,
  reasonOf,
  sinceOf,
  stillWaits,
} from "./later-store.ts";
import type { Kept } from "./later-store.ts";
import { LATER, nameOf, UP_NEXT } from "./later-tables.ts";
import { Item } from "./shapes.ts";
import type { Entry, List, Problem } from "./shapes.ts";
import { unavailable } from "./store.ts";

/** The most a list gives at once. */
const PAGE = 200;

/** Who serves the lists kept here. */
const OWN = "watching";

/** What a caller of the two reads narrows them by. */
export interface Narrowed {
  readonly accounts?: Readonly<Record<string, readonly string[]>>;
  readonly services?: readonly string[];
}

/** A thing on a list other than the two, and that list. */
interface Listed {
  readonly entry: Entry;
  readonly on: Waiting["on"][number];
}

const holdsWhatWaits = ({ kind }: List) =>
  kind === "watch_later" || kind === "watchlist";

/** A list kept here, with what watching::list-items::remove takes to name the thing on it. */
const onOwn = (item: Item, list: string, name: string) => {
  const on = {
    item_id: item.id,
    item_service: item.service,
    list,
    name,
    service: OWN,
  };
  return item.account === undefined
    ? on
    : { ...on, item_account: item.account };
};

const ArchivedRow = Schema.Struct({
  added_at: Schema.NullOr(Schema.String),
  item: Schema.Union([Item, Schema.fromJsonString(Item)]),
  list: Schema.String,
  name: Schema.String,
});
const decodeArchived = Schema.decodeUnknownEffect(Schema.Array(ArchivedRow));

/** What an archive's own watchlists hold: they are kept here, so no service is asked. */
const archivesLists = Effect.gen(function* archivesLists() {
  const sql = yield* SqlClient.SqlClient;
  const found =
    yield* sql`SELECT i.item, i.added_at, l.id AS list, l.name FROM watching_own_list_items i
      JOIN watching_own_lists l ON l.id = i.list_id
      WHERE i.removed = 0 AND l.kind IN ('watch_later', 'watchlist') AND l.id NOT IN (${LATER}, ${UP_NEXT})
      ORDER BY l.name, l.id, i.position`.pipe(Effect.flatMap(decodeArchived));
  return found.map(({ added_at: at, item, list, name }): Listed => ({
    entry: at === null ? { item } : { added_at: at, item },
    on: onOwn(item, list, name),
  }));
});

/** The Watch Later and watchlists of every service asked, and what could not be read of them. */
const servicesLists = ({ accounts, services }: Narrowed) =>
  Effect.gen(function* asking() {
    const asked: Types.Mutable<Narrowed> & { readonly except: string } = {
      except: OWN,
    };
    if (accounts !== undefined) {
      asked.accounts = accounts;
    }
    if (services !== undefined) {
      asked.services = services.filter((each) => each !== OWN);
    }
    const { problems, results } = yield* fanOut(
      "lists::list",
      asked,
      (contracts, { account }) =>
        Effect.gen(function* listsOfOne() {
          const who = account === undefined ? {} : { account };
          const page = yield* call(contracts.lists, { ...who, limit: PAGE });
          const read = yield* Effect.forEach(
            page.lists.filter(holdsWhatWaits),
            (list) =>
              call(contracts.listItems, {
                ...who,
                limit: PAGE,
                list: list.id,
              }).pipe(
                Effect.result,
                Effect.map((answer) => ({ answer, list }))
              ),
            { concurrency: 4 }
          );
          return {
            account: page.account,
            incomplete: page.incomplete,
            isCut: page.next_cursor !== null,
            next_cursor: null,
            read,
          };
        })
    );
    const said: Problem[] = [...problems];
    const listed: Listed[] = [];
    for (const { source, value } of results) {
      const cut = (what: string) => {
        said.push({
          ...source,
          code: "cut_short",
          message: `${sourceKey(source)} has more ${what} than were read; read the rest with watching::lists::list and watching::list-items::list.`,
        });
      };
      said.push(...incompleteProblems(source, value.incomplete));
      if (value.isCut) {
        cut("lists");
      }
      for (const { answer, list } of value.read) {
        if (Result.isFailure(answer)) {
          const problem = asProblem(source, answer.failure);
          said.push({
            ...problem,
            message: `${list.name}: ${problem.message}`,
          });
          continue;
        }
        const { entries, incomplete, next_cursor: next } = answer.success;
        for (const problem of incompleteProblems(source, incomplete)) {
          said.push({
            ...problem,
            message: `${list.name}: ${problem.message}`,
          });
        }
        if (next !== null) {
          cut(`on ${list.name}`);
        }
        const { account } = value;
        const on = {
          account,
          list: list.id,
          name: list.name,
          service: list.service,
        };
        for (const { item, ...rest } of entries) {
          const entry = {
            ...rest,
            item: { ...item, account: item.account ?? account },
          };
          listed.push({ entry, on: { ...on, item_id: item.id } });
        }
      }
    }
    return { listed, problems: said };
  });

/** A thing that waits, as it is put together from the lists it is on. */
interface Gathered {
  /** Where in the queue its line stands, when it has one. */
  readonly queuedAt?: number | undefined;
  readonly item: Item;
  readonly on: Waiting["on"];
  readonly place: number | undefined;
  readonly savedAt: string | undefined;
  readonly why: string | undefined;
}

export const asWaiting = ({
  item,
  on,
  place,
  savedAt,
  why,
}: Gathered): Waiting => {
  const waiting: Types.Mutable<Waiting> = { item, on };
  if (place !== undefined) {
    waiting.place = place;
  }
  if (savedAt !== undefined) {
    waiting.saved_at = savedAt;
  }
  if (why !== undefined) {
    waiting.why = why;
  }
  return waiting;
};

/** A thing kept here, with its place when it is queued. */
export const keptHere = (
  { added_at: savedAt, item, why }: Pick<Kept, "added_at" | "item" | "why">,
  list: string,
  place: number | undefined
): Gathered => ({
  item,
  on: [onOwn(item, list, nameOf(list))],
  place,
  savedAt,
  why: why ?? undefined,
});

/** The queue in its order, then the newest saved first; what gives no time comes last. */
const inOrder = (a: Gathered, b: Gathered) => {
  if (a.place !== undefined || b.place !== undefined) {
    return (
      (a.place ?? Number.POSITIVE_INFINITY) -
      (b.place ?? Number.POSITIVE_INFINITY)
    );
  }
  const time = ({ savedAt }: Gathered) =>
    savedAt === undefined ? 0 : Date.parse(savedAt);
  return time(b) - time(a);
};

/** Says of each service whose plays could not be told apart what would tell them. */
const toldApart = (services: ReadonlySet<string>): Problem[] =>
  [...services].map((service) => ({
    code: "several_viewers",
    message: `Somebody finished a thing that waits here on ${service}, and none of that service's viewers is in my_viewers, so it stays: put the person's own viewer names, as watching::history::list gives them, into that setting of watching.`,
    service,
  }));

/** A line kept here, waiting or not, or a thing on another list. */
type Part =
  | { readonly at: number; readonly item: Item; readonly row: Kept }
  | { readonly item: Item; readonly listed: Listed };

/** What becomes of one thing: it waits, or it is left out, and why. */
const judged = (
  { keys, parts }: Together<Part>,
  plays: Plays
): Gathered | "finished" | "nothing" | "taken_off" => {
  const lines = parts.filter((part) => "row" in part);
  const listed = parts.flatMap((part) =>
    "listed" in part ? [part.listed] : []
  );
  const others = listed.map(({ on }) => on);
  const kept = lines.filter(({ row }) => row.removed === 0);
  const waiting = kept.filter(
    ({ row }) => !plays.isFinished(keys, sinceOf(row))
  );
  const [first] = waiting;
  if (first !== undefined) {
    return {
      ...keptHere(first.row, first.row.list_id, undefined),
      queuedAt: first.row.list_id === UP_NEXT ? first.at : undefined,
      on: [
        ...waiting.flatMap(
          ({ row }) => keptHere(row, row.list_id, undefined).on
        ),
        ...others,
      ],
      why: reasonOf(waiting.map(({ row }) => row)),
    };
  }
  const [entry] = listed;
  if (entry === undefined) {
    return kept.length > 0 ? "finished" : "nothing";
  }
  if (lines.length > kept.length) {
    return "taken_off";
  }
  // On several lists, it waits since it was put on the last of them.
  const dates = listed
    .flatMap(({ entry: { added_at: at } }) => (at === undefined ? [] : [at]))
    .toSorted((a, b) => Date.parse(a) - Date.parse(b));
  return plays.isFinished(keys, { at: dates.at(-1) })
    ? "finished"
    : {
        item: entry.entry.item,
        on: others,
        place: undefined,
        savedAt: dates[0],
        why: undefined,
      };
};

/** Everything that waits; with `begun`, the plays also say how far each thing got. */
export const gather = (narrowed: Narrowed, begun: boolean) =>
  Effect.gen(function* gathering() {
    const { listed: theirs, problems } = yield* servicesLists(narrowed);
    const { archived, rows } = yield* Effect.all({
      archived: archivesLists,
      rows: readKept,
    }).pipe(Effect.mapError(unavailable));
    const listed = [...archived, ...theirs];
    const asked = [
      ...rows.filter(({ removed }) => removed === 0),
      ...listed.map(({ entry }) => entry),
    ];
    const isDated = asked.every((each) => each.added_at !== undefined);
    let since: string | undefined;
    for (const each of asked) {
      since = earlier(since, each.added_at);
    }
    const plays = yield* readPlays({
      begun,
      ids: asked.map(({ item }) => item.id),
      since: isDated && !begun ? since : undefined,
    }).pipe(Effect.mapError(unavailable));
    const leftOut = { finished: 0, taken_off: 0 };
    const waiting: {
      readonly keys: ReadonlySet<string>;
      readonly thing: Gathered;
    }[] = [];
    const parts: Part[] = [
      ...rows.map((row, at) => ({ at, item: row.item, row })),
      ...listed.map((each) => ({ item: each.entry.item, listed: each })),
    ];
    for (const group of together(parts, ({ item }) => item)) {
      const thing = judged(group, plays);
      if (thing === "finished" || thing === "taken_off") {
        leftOut[thing] += 1;
      } else if (thing !== "nothing") {
        waiting.push({
          keys: group.keys,
          thing: {
            ...thing,
            // Handed back to save or remove, it leads to all of its places.
            item: withIdsOf(
              thing.item,
              group.parts.map((part) => part.item)
            ),
          },
        });
      }
    }
    const queue = waiting
      .flatMap(({ thing: { queuedAt } }) => queuedAt ?? [])
      .toSorted((a, b) => a - b);
    const placed = waiting.map(({ keys, thing }) => ({
      keys,
      thing:
        thing.queuedAt === undefined
          ? thing
          : { ...thing, place: queue.indexOf(thing.queuedAt) + 1 },
    }));
    return {
      leftOut,
      plays,
      problems: [...problems, ...toldApart(plays.unsure)],
      waiting: placed.toSorted((a, b) => inOrder(a.thing, b.thing)),
    };
  });

/** One of the two lists as it is read by itself: what still waits on it. */
export const waitingOn = (list: string) =>
  readBoth().pipe(
    Effect.map(({ plays, rows }) =>
      rows.filter((row) => row.list_id === list && stillWaits(plays)(row))
    )
  );
