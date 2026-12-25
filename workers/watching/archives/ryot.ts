/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Ryot's export (ryot.sql) as an archive for watching::archives::import. Films and episodes come
// over; what the history has no kind for (books, games, music, …) is counted, never dropped
// silently. Items are named in TMDB, where Ryot had them from, since Ryot's own ids mean nothing
// once it is gone.
import { Schema } from "effect";
import type { Types } from "effect";

import type {
  ArchiveEntry,
  ArchiveList,
  ArchivePlay,
  ArchiveRating,
} from "../src/archive.contracts.ts";
import type { Item } from "../src/shapes.ts";

const Maybe = <S extends Schema.Top>(schema: S) => Schema.NullOr(schema);
const Thing = Schema.Struct({
  id: Schema.String,
  identifier: Schema.String,
  lot: Schema.String,
  minutes: Maybe(Schema.Finite),
  published: Maybe(Schema.String),
  source: Schema.String,
  title: Schema.String,
  tvdb: Maybe(Schema.String),
});
type Thing = typeof Thing.Type;
const Episode = Schema.Struct({
  episode: Schema.Int,
  id: Maybe(Schema.String),
  minutes: Maybe(Schema.Finite),
  name: Maybe(Schema.String),
  published: Maybe(Schema.String),
  season: Schema.Int,
  thing: Schema.String,
});
type Episode = typeof Episode.Type;
const Place = {
  episode: Maybe(Schema.Int),
  season: Maybe(Schema.Int),
};
const Seen = Schema.Struct({
  ...Place,
  finished: Maybe(Schema.String),
  id: Schema.String,
  percent: Schema.Finite,
  providers: Schema.Array(Schema.String),
  started: Maybe(Schema.String),
  state: Schema.String,
  thing: Schema.String,
  updated: Schema.String,
});
type Seen = typeof Seen.Type;
const Review = Schema.Struct({
  ...Place,
  id: Schema.String,
  posted: Schema.String,
  rating: Maybe(Schema.Finite),
  text: Schema.Boolean,
  thing: Maybe(Schema.String),
});
const Collection = Schema.Struct({
  description: Maybe(Schema.String),
  id: Schema.String,
  name: Schema.String,
});
const Member = Schema.Struct({
  added: Schema.String,
  collection: Schema.String,
  thing: Maybe(Schema.String),
});
const Line = Schema.Struct({
  collection: Schema.optionalKey(Collection),
  episode: Schema.optionalKey(Episode),
  member: Schema.optionalKey(Member),
  review: Schema.optionalKey(Review),
  seen: Schema.optionalKey(Seen),
  thing: Schema.optionalKey(Thing),
  users: Schema.optionalKey(Schema.Int),
});
const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(Line));

export interface Archived {
  readonly entries: readonly ArchiveEntry[];
  /** What the history has no place for, by what it is, with how many. */
  readonly leftOut: Readonly<Record<string, number>>;
  readonly lists: readonly ArchiveList[];
  readonly plays: readonly ArchivePlay[];
  readonly ratings: readonly ArchiveRating[];
}

/** Lists Ryot fills by itself from what was seen: the plays say the same. */
const DERIVED = new Set(["Completed", "In Progress", "Monitoring"]);

/** A text that says something: Ryot keeps some empty. */
const said = (text: string | null | undefined) =>
  text === null || text === "" ? undefined : text;

const iso = (time: string) => new Date(time).toISOString();

const wherePlayed = (providers: readonly string[]) => {
  const played = providers.filter((name) => name !== "Trakt");
  if (played.length > 0) {
    return played.join(", ");
  }
  return providers.length > 0 ? "Not known; noted in Trakt" : "Not known";
};

/** What every item has: its length and date where Ryot knew them. */
const dated = (minutes: number | null, published: string | null) => {
  const known: Types.Mutable<Pick<Item, "duration_seconds" | "published_at">> =
    {};
  if (minutes !== null && minutes > 0) {
    known.duration_seconds = Math.round(minutes * 60);
  }
  if (published !== null && !Number.isNaN(Date.parse(published))) {
    known.published_at = iso(published);
  }
  return known;
};

/** A film, or a show as a whole. */
const titleItem = (thing: Thing, playsIn: string): Item => {
  const id = `${thing.lot === "movie" ? "movie" : "tv"}/${thing.identifier}`;
  const ids =
    thing.tvdb === null
      ? { tmdb: thing.identifier }
      : { tmdb: thing.identifier, tvdb: thing.tvdb };
  return {
    ...dated(thing.minutes, thing.published),
    external_ids: ids,
    id,
    kind: thing.lot === "movie" ? "movie" : "show",
    plays_in: playsIn,
    service: "tmdb",
    title: thing.title,
    url: `https://www.themoviedb.org/${id}`,
  };
};

const episodeItem = (
  thing: Thing,
  place: { readonly episode: number; readonly season: number },
  details: Episode | undefined,
  playsIn: string
): Item => {
  const id = `tv/${thing.identifier}/season/${place.season}/episode/${place.episode}`;
  const item: Types.Mutable<Item> = {
    ...dated(details?.minutes ?? null, details?.published ?? null),
    id,
    kind: "episode",
    plays_in: playsIn,
    service: "tmdb",
    show: { ...place, title: thing.title },
    title: said(details?.name) ?? `Episode ${place.episode}`,
    url: `https://www.themoviedb.org/${id}`,
  };
  const catalogued = said(details?.id);
  if (catalogued !== undefined) {
    item.external_ids = { tmdb: catalogued };
  }
  return item;
};

const playOf = (seen: Seen, item: Item): ArchivePlay => {
  const finished = seen.state === "completed";
  const play: Types.Mutable<ArchivePlay> = {
    at: iso((finished ? seen.finished : null) ?? seen.updated),
    finished,
    item,
    key: `ryot:${seen.id}`,
  };
  if (seen.started !== null) {
    play.started_at = iso(seen.started);
  }
  if (!finished && item.duration_seconds !== undefined) {
    play.position_seconds = Math.round(
      (item.duration_seconds * seen.percent) / 100
    );
  }
  return play;
};

/** One episode among all the export's. */
const placeOf = (thing: string, season: number, episode: number) =>
  `${thing}/${season}/${episode}`;

/** Reads the export. Throws on a line it does not know, naming the line and nothing it holds. */
export const readRyot = (text: string): Archived => {
  const lines = text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, index) => {
      try {
        const read = decodeLine(line);
        if (Object.keys(read).length === 0) {
          throw new Error("no kind of line this reads");
        }
        return read;
      } catch {
        // The schema's own message quotes the line, which is the person's.
        throw new Error(`Line ${index + 1} of the export does not read.`);
      }
    });
  const all = <K extends keyof typeof Line.Type>(name: K) =>
    lines.flatMap((line) => {
      const { [name]: value } = line;
      return value === undefined ? [] : [value];
    });
  const [users] = all("users");
  if (users !== 1) {
    throw new Error(
      `The export must be of one person's Ryot; this one has ${users ?? "no line saying how many"}.`
    );
  }
  const things = new Map(all("thing").map((thing) => [thing.id, thing]));
  const episodes = new Map(
    all("episode").map((each) => [
      placeOf(each.thing, each.season, each.episode),
      each,
    ])
  );
  const leftOut: Record<string, number> = {};
  const leave = (what: string) => {
    leftOut[what] = (leftOut[what] ?? 0) + 1;
  };
  /** The item a line is about, or undefined, counted, when the history has no kind for it. */
  const itemOf = (
    what: string,
    line: {
      readonly episode?: number | null;
      readonly season?: number | null;
      readonly thing: string | null;
    },
    playsIn = "Not known"
  ): Item | undefined => {
    const thing = things.get(line.thing ?? "");
    if (thing === undefined) {
      leave(`${what} of no film or show`);
      return;
    }
    if (
      thing.source !== "tmdb" ||
      (thing.lot !== "movie" && thing.lot !== "show")
    ) {
      leave(`${what} of ${thing.lot} from ${thing.source}`);
      return;
    }
    const { episode = null, season = null } = line;
    if (thing.lot === "show" && season !== null && episode !== null) {
      return episodeItem(
        thing,
        { episode, season },
        episodes.get(placeOf(thing.id, season, episode)),
        playsIn
      );
    }
    return titleItem(thing, playsIn);
  };

  const plays = all("seen").flatMap((seen) => {
    const item = itemOf("play", seen, wherePlayed(seen.providers));
    if (item === undefined) {
      return [];
    }
    // Kept as plays; what the history cannot say of them is counted.
    if (seen.state !== "completed" && seen.state !== "in_progress") {
      leave(`mark ${seen.state} of a play kept unfinished`);
    }
    if (seen.state === "completed" && seen.finished === null) {
      leave("end of a play, taken from when Ryot last changed it");
    }
    const play = playOf(seen, item);
    if (
      play.finished === false &&
      play.position_seconds === undefined &&
      seen.percent > 0
    ) {
      leave("how far a play got, in an item of unknown length");
    }
    return [play];
  });
  const ratings = all("review").flatMap((review): ArchiveRating[] => {
    if (review.text) {
      leave("review text");
    }
    if (review.rating === null) {
      return [];
    }
    const item = itemOf("rating", review);
    return item === undefined
      ? []
      : [
          {
            item,
            key: `ryot:${review.id}`,
            rated_at: iso(review.posted),
            // Ryot keeps every rating out of 100, whatever scale it shows.
            rating: review.rating / 10,
          },
        ];
  });
  const members = all("member");
  const lists: ArchiveList[] = [];
  const entries: ArchiveEntry[] = [];
  for (const { description, id, name } of all("collection")) {
    const held = members.filter(({ collection }) => collection === id);
    if (held.length === 0) {
      leave("empty list");
      continue;
    }
    if (DERIVED.has(name)) {
      leftOut[`entry of Ryot's own list ${name}`] = held.length;
      continue;
    }
    const list: Types.Mutable<ArchiveList> = {
      key: id,
      kind: name === "Watchlist" ? "watchlist" : "other",
      name,
    };
    const about = said(description);
    if (about !== undefined) {
      list.description = about;
    }
    lists.push(list);
    for (const [position, member] of held.entries()) {
      const item = itemOf("list entry", member);
      if (item !== undefined) {
        entries.push({ added_at: iso(member.added), item, list: id, position });
      }
    }
  }
  return { entries, leftOut, lists, plays, ratings };
};
