// Confluence sites in memory, for the events' tests and their proof on a real engine (live/): pages and
// blog posts with their versions, listed as Confluence's REST API v2 documents: sorted as asked (oldest
// id first when not), the newest version alone, a cursor that says after which one to go on, and every
// answer saying when it was given. A record holds words that must never leave it.
import type { Answer, Sent } from "connect/testing";

/** What no event, log or cursor may hold. */
export const WORDS = "words nobody else may read";

export interface FakeContent {
  author: string;
  created: number;
  readonly id: string;
  /** Set to list the record as something Confluence never sent before. */
  odd?: unknown;
  space: string;
  status: "archived" | "current" | "draft" | "trashed";
  version: { at: number; by: string; number: number };
}

const isoOf = (ms: number) => new Date(ms).toISOString();

/** Confluence's clock: it stands still until a test moves it, or runs with `now`. */
export const fakeClock = (now?: () => number) => {
  let time = Date.parse("2026-12-20T10:00:00.000Z");
  const read = () => now?.() ?? time;
  return {
    iso: () => isoOf(read()),
    /** Moves it on by seconds. */
    later: (seconds: number) => {
      time += seconds * 1000;
    },
    time: read,
  };
};

const shown = (one: FakeContent) =>
  one.odd ?? {
    _links: { webui: `/spaces/ENG/pages/${one.id}/${WORDS}` },
    authorId: one.author,
    createdAt: isoOf(one.created),
    id: one.id,
    spaceId: one.space,
    status: one.status,
    title: WORDS,
    version: {
      authorId: one.version.by,
      createdAt: isoOf(one.version.at),
      message: WORDS,
      minorEdit: false,
      number: one.version.number,
    },
  };

/** Newest version first; of the same moment, the higher id first. */
const newestFirst = (a: FakeContent, b: FakeContent) =>
  b.version.at - a.version.at || Number(b.id) - Number(a.id);

interface Links {
  base: string;
  next?: string;
}

/** One list: a site's pages, or its blog posts. */
const fakeList = (
  clock: ReturnType<typeof fakeClock>,
  path: string,
  listed: readonly FakeContent["status"][]
) => {
  const all: FakeContent[] = [];
  let ids = 100;
  const add = (given: Partial<FakeContent> = {}) => {
    ids += 1;
    const made: FakeContent = {
      author: "ada",
      created: clock.time(),
      id: String(ids),
      space: "7",
      status: "current",
      version: { at: clock.time(), by: given.author ?? "ada", number: 1 },
      ...given,
    };
    all.push(made);
    return made;
  };
  return {
    add,
    all,
    answer: (query: Sent["query"] = {}): Answer => {
      const sorted = all
        .filter(({ status }) => listed.includes(status))
        .toSorted(
          query.sort === "-modified-date"
            ? newestFirst
            : (a, b) => Number(a.id) - Number(b.id)
        );
      const [time, id] = (query.cursor ?? "").split("_");
      const from =
        id === undefined
          ? sorted
          : sorted.filter(
              (one) =>
                one.version.at < Number(time) ||
                (one.version.at === Number(time) && Number(one.id) < Number(id))
            );
      const limit = Number(query.limit ?? 25);
      const results = from.slice(0, limit);
      const last = results.at(-1);
      const links: Links = {
        base: `https://example.com/${WORDS}`,
      };
      if (last !== undefined && from.length > limit) {
        links.next = `/wiki/api/v2/${path}?limit=${limit}&cursor=${last.version.at}_${last.id}`;
      }
      return {
        body: { _links: links, results: results.map(shown) },
        headers: { date: new Date(clock.time()).toUTCString() },
        status: 200,
      };
    },
    /** A new version, by somebody. */
    edit: (one: FakeContent, by = "bob") => {
      one.version = {
        at: clock.time(),
        by,
        number: one.version.number + 1,
      };
    },
  };
};
export type FakeList = ReturnType<typeof fakeList>;

export const fakeSite = (clock: ReturnType<typeof fakeClock>) => {
  const pages = fakeList(clock, "pages", ["current", "archived"]);
  const posts = fakeList(clock, "blogposts", ["current"]);
  return {
    /** What the site answers a GET below /wiki/api/v2. */
    answer: (rest: string, query: Sent["query"]): Answer => {
      if (rest === "/pages") {
        return pages.answer(query);
      }
      return rest === "/blogposts"
        ? posts.answer(query)
        : { body: null, status: 404 };
    },
    pages,
    posts,
  };
};
export type FakeSite = ReturnType<typeof fakeSite>;
