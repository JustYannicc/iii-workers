// What the history says of things that wait: whether one was finished since it was saved, how far
// it got, and the last finished episode of a show. Worked out on every read, so a play that is
// corrected or forgotten later counts as it then stands.
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ByKey, keysOf } from "./by-thing.ts";
import { settings } from "./settings.ts";
import { Item } from "./shapes.ts";
import { notHidden } from "./store.ts";

const PlayRow = Schema.Struct({
  account: Schema.NullOr(Schema.String),
  at: Schema.String,
  at_ms: Schema.Finite,
  finished: Schema.Finite,
  id: Schema.String,
  item: Schema.Union([Item, Schema.fromJsonString(Item)]),
  position_seconds: Schema.NullOr(Schema.Finite),
  service: Schema.String,
  started_ms: Schema.Finite,
  viewer: Schema.NullOr(Schema.String),
});
type Play = typeof PlayRow.Type;
const decodePlays = Schema.decodeUnknownEffect(Schema.Array(PlayRow));

const ViewerRow = Schema.Struct({
  service: Schema.String,
  viewer: Schema.String,
});
const decodeViewers = Schema.decodeUnknownEffect(Schema.Array(ViewerRow));

/** How many plays one read brings. */
const PART = 1000;

/** The item as its play names it: a service may give the account beside it only. */
const itemOf = ({ account, item }: Play): Item =>
  item.account === undefined && account !== null ? { ...item, account } : item;

/** Whose a play is: the person's, somebody else's, or nobody can say. */
type Whose = "mine" | "other" | "unsure";

/** Since when a thing waits. */
export interface Since {
  /** Saved after it was finished: only a play begun since then finishes it again. */
  readonly again?: boolean;
  /** Without it nobody knows, and any finished play counts. */
  readonly at: string | undefined;
}

/** A show by its title: a series of books is not the series filmed of it. */
const showOf = (kind: Item["kind"], title: string) =>
  JSON.stringify([kind === "audiobook", title.trim().toLowerCase()]);

/** What the plays say of a thing, which is given by all of its keys. */
export class Plays {
  /** Services with a finished play of a thing asked about, when nobody can say whose it is. */
  readonly unsure = new Set<string>();
  readonly #shows = new Map<string, Play>();
  readonly #things = new ByKey<Play>();
  readonly #whose: (play: Play) => Whose;

  /** `plays` are the newest first. */
  constructor(plays: readonly Play[], whose: (play: Play) => Whose) {
    this.#whose = whose;
    for (const play of plays) {
      this.#things.add(keysOf(itemOf(play)), play);
      const show = play.item.show?.title;
      if (play.finished === 1 && show !== undefined && whose(play) === "mine") {
        const name = showOf(play.item.kind, show);
        if (!this.#shows.has(name)) {
          this.#shows.set(name, play);
        }
      }
    }
  }

  isFinished(keys: Iterable<string>, { again, at }: Since): boolean {
    const sinceMs = at === undefined ? 0 : Date.parse(at);
    const ended = this.#things
      .of(keys)
      .filter(
        (play) =>
          play.finished === 1 &&
          (again === true ? play.started_ms : play.at_ms) >= sinceMs
      );
    if (ended.some((play) => this.#whose(play) === "mine")) {
      return true;
    }
    for (const play of ended) {
      if (this.#whose(play) === "unsure") {
        this.unsure.add(play.service);
      }
    }
    return false;
  }

  /** The last play of it, when that one was begun and not finished. */
  begun(keys: Iterable<string>): Play | undefined {
    const [last] = this.#things
      .of(keys)
      .filter((play) => this.#whose(play) === "mine")
      .toSorted((a, b) => b.at_ms - a.at_ms);
    return last?.finished === 0 ? last : undefined;
  }

  /** The episode of its show that was finished last. */
  lastOfShow({ kind, show }: Item): Play | undefined {
    return show === undefined
      ? undefined
      : this.#shows.get(showOf(kind, show.title));
  }
}

/**
 * Plays that name nobody are the engine owner's. Of those that name somebody, the names in
 * my_viewers count; while it holds none, so does the only name a service has.
 */
const whoseFor = Effect.gen(function* whoseFor() {
  const sql = yield* SqlClient.SqlClient;
  const { my_viewers: mine } = yield* settings.get;
  const named =
    yield* sql`SELECT DISTINCT service, viewer FROM watching_plays WHERE viewer IS NOT NULL AND forgotten = 0`.pipe(
      Effect.flatMap(decodeViewers)
    );
  const viewers = Map.groupBy(named, ({ service }) => service);
  return ({ service, viewer }: Play): Whose => {
    if (viewer === null || mine.includes(viewer)) {
      return "mine";
    }
    const known = viewers.get(service) ?? [];
    if (mine.length === 0 && known.length === 1) {
      return "mine";
    }
    return known.some((each) => mine.includes(each.viewer))
      ? "other"
      : "unsure";
  };
});

/** Which plays a read needs. */
export interface Wanted {
  /** Begun ones too, which say how far a thing got. */
  readonly begun: boolean;
  /** The ids of the things asked about; what a catalogue knows is read whatever its id. */
  readonly ids: readonly string[];
  /** Nothing from before this is asked about. */
  readonly since: string | undefined;
}

export const readPlays = ({ begun, ids, since }: Wanted) =>
  Effect.gen(function* reading() {
    const sql = yield* SqlClient.SqlClient;
    const whose = yield* whoseFor;
    if (ids.length === 0) {
      return new Plays([], whose);
    }
    const asked = JSON.stringify([...new Set(ids)]);
    const found: Play[] = [];
    let part: readonly Play[] = [];
    do {
      const last = found.at(-1);
      const where = [
        sql`forgotten = 0`,
        notHidden(sql),
        sql`at_ms >= ${since === undefined ? 0 : Date.parse(since)}`,
        sql`(json_extract(item, '$.external_ids') IS NOT NULL
          OR (${begun ? 1 : 0} = 1 AND json_extract(item, '$.kind') = 'episode')
          OR item_id IN (SELECT value FROM json_each(${asked})))`,
      ];
      if (!begun) {
        where.push(sql`finished = 1`);
      }
      if (last !== undefined) {
        where.push(
          sql`(at_ms < ${last.at_ms} OR (at_ms = ${last.at_ms} AND id < ${last.id}))`
        );
      }
      part =
        yield* sql`SELECT id, item, service, account, viewer, at, at_ms, finished, position_seconds, started_ms
          FROM watching_plays WHERE ${sql.and(where)}
          ORDER BY at_ms DESC, id DESC LIMIT ${PART}`.pipe(
          Effect.flatMap(decodePlays)
        );
      found.push(...part);
    } while (part.length === PART);
    return new Plays(found, whose);
  });
