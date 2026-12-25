// Jira sites in memory, for the event's tests and its proof on a real engine (live/): issues with who
// reported, is assigned and watches them, their status moves and comments, answered as Jira's REST
// API v3 documents and does. The search bounds `updated` by the minute, pages by a token that counts
// places, and can be behind the issues; an issue's times are in the person's own time zone, a bulk
// changelog's are milliseconds, newest first; every answer says when it was given.
import type { Answer, Sent } from "connect/testing";
import { Option, Schema } from "effect";

/** What no event, log or cursor may hold. */
export const WORDS = "words nobody else may read";

export type Status = "done" | "indeterminate" | "new";
interface Act {
  readonly at: number;
  readonly by: string;
  readonly id: string;
  readonly to: string | null;
}
export interface FakeIssue {
  assignee?: string;
  comments: Act[];
  created: number;
  creator: string;
  readonly id: string;
  key: string;
  moves: Act[];
  reporter: string;
  status: { readonly category: string; readonly id: string };
  updated: number;
  watchers: string[];
}

const MINUTE = 60_000;
const ZONE = 3_600_000;
const STATUSES: Readonly<Record<Status, FakeIssue["status"]>> = {
  done: { category: "done", id: "30" },
  indeterminate: { category: "indeterminate", id: "20" },
  new: { category: "new", id: "10" },
};
const person = (id: string) => ({ accountId: id, displayName: WORDS });
/** As Jira writes an issue's times: in the person's zone, the offset without a colon. */
const local = (ms: number) =>
  new Date(ms + ZONE).toISOString().replace("Z", "+0100");

/** The fields that were asked for. */
const shown = (issue: FakeIssue, wanted: readonly string[]) =>
  Object.fromEntries(
    Object.entries({
      created: local(issue.created),
      creator: person(issue.creator),
      status: {
        id: issue.status.id,
        name: WORDS,
        statusCategory: { key: issue.status.category, name: WORDS },
      },
      summary: WORDS,
      updated: local(issue.updated),
    }).filter(([name]) => wanted.includes(name))
  );

const Search = Schema.Struct({
  fields: Schema.Array(Schema.String),
  jql: Schema.String,
  maxResults: Schema.Int,
  nextPageToken: Schema.optionalKey(Schema.String),
});
const Moves = Schema.Struct({
  fieldIds: Schema.Array(Schema.String),
  issueIdsOrKeys: Schema.Array(Schema.String),
  maxResults: Schema.Int,
  nextPageToken: Schema.optionalKey(Schema.String),
});
const searchIn = Schema.decodeUnknownOption(Search);
const movesIn = Schema.decodeUnknownOption(Moves);

const refused = (status: number): Answer => ({
  body: { errorMessages: [WORDS] },
  status,
});

/** The time every site of a test goes by: it stands until it is moved, or is the one it is given. */
export const fakeClock = (given?: () => number) => {
  let now = Date.parse("2026-12-20T10:00:00.000Z");
  const time = given ?? (() => now);
  return {
    iso: () => new Date(time()).toISOString(),
    later: (seconds: number) => {
      now += seconds * 1000;
    },
    time,
  };
};
export type FakeClock = ReturnType<typeof fakeClock>;

export const fakeSite = (clock: FakeClock, firstId = 10_000) => {
  const { time } = clock;
  const issues: FakeIssue[] = [];
  // What the search knows of an issue, by id: as it is, but while the index is behind.
  const indexed = new Map<string, FakeIssue>();
  const ahead = new Map<string, FakeIssue>();
  let behind = false;
  let watching = true;
  let made = 0;
  let movesAPage = Number.POSITIVE_INFINITY;
  let odd = false;
  const nextId = () => {
    made += 1;
    return String(firstId + made);
  };
  const index = (issue: FakeIssue) => {
    indexed.set(issue.id, structuredClone(issue));
  };
  const changed = (issue: FakeIssue, more: Partial<FakeIssue> = {}) => {
    Object.assign(issue, more, { updated: time() });
    if (!behind) {
      index(issue);
    }
  };

  const search = (user: string, asked: typeof Search.Type): Answer => {
    const { jql, maxResults, nextPageToken = "0" } = asked;
    if (!watching && jql.includes("watcher")) {
      return refused(400);
    }
    const from = Number(/updated >= (?<ms>\d+)/u.exec(jql)?.groups?.ms ?? 0);
    const direction = jql.includes("updated ASC") ? 1 : -1;
    const found = [...indexed.values()]
      .filter(
        (issue) =>
          Math.floor(issue.updated / MINUTE) >= Math.floor(from / MINUTE) &&
          ((jql.includes("reporter = currentUser()") &&
            issue.reporter === user) ||
            (jql.includes("assignee = currentUser()") &&
              issue.assignee === user) ||
            (jql.includes("watcher = currentUser()") &&
              issue.watchers.includes(user)))
      )
      .toSorted(
        (a, b) =>
          direction * (a.updated - b.updated) || Number(a.id) - Number(b.id)
      );
    const start = Number(nextPageToken);
    const end = start + maxResults;
    const body = {
      isLast: end >= found.length,
      issues: found
        .slice(start, end)
        .map((known) => ahead.get(known.id) ?? known)
        .map((issue) => ({
          fields: shown(issue, asked.fields),
          id: issue.id,
          key: issue.key,
        })),
    };
    return {
      body:
        end >= found.length ? body : { ...body, nextPageToken: String(end) },
      status: 200,
    };
  };

  const changelog = (asked: typeof Moves.Type): Answer => {
    const start = Number(asked.nextPageToken ?? "0");
    const end = start + Math.min(asked.maxResults, movesAPage);
    const all = issues
      .filter(({ id }) => asked.issueIdsOrKeys.includes(id))
      .flatMap((issue) =>
        issue.moves.map((move) => ({ issueId: issue.id, move }))
      );
    return {
      body: {
        issueChangeLogs: [
          ...(odd ? [{ issueId: 7 }] : []),
          ...asked.issueIdsOrKeys.map((issueId) => ({
            changeHistories: all
              .slice(start, end)
              .flatMap((each) =>
                each.issueId === issueId
                  ? [
                      {
                        author: person(each.move.by),
                        created: each.move.at,
                        id: each.move.id,
                        items: [
                          {
                            field: "status",
                            fieldId: "status",
                            fromString: WORDS,
                            to: each.move.to,
                            toString: WORDS,
                          },
                        ],
                      },
                    ]
                  : []
              )
              .toReversed(),
            issueId,
          })),
        ],
        nextPageToken: end < all.length ? String(end) : null,
      },
      status: 200,
    };
  };

  const answerOf = (user: string, path: string, body: Sent["body"]): Answer => {
    if (path === "/search/jql") {
      return Option.match(searchIn(body), {
        onNone: () => refused(400),
        onSome: (asked) => search(user, asked),
      });
    }
    if (path === "/changelog/bulkfetch") {
      return Option.match(movesIn(body), {
        onNone: () => refused(400),
        onSome: changelog,
      });
    }
    const id = /^\/issue\/(?<id>\d+)\/comment$/u.exec(path)?.groups?.id;
    const issue = issues.find((each) => each.id === id);
    return issue === undefined
      ? refused(404)
      : {
          body: {
            comments: issue.comments.toReversed().map((comment) => ({
              author: person(comment.by),
              body: { content: [{ text: WORDS, type: "text" }], type: "doc" },
              created: local(comment.at),
              id: comment.id,
            })),
          },
          status: 200,
        };
  };

  return {
    answer: (user: string, path: string, body?: Sent["body"]): Answer => ({
      headers: { date: new Date(time()).toUTCString() },
      ...answerOf(user, path, body),
    }),
    /** Somebody writes a comment. */
    comment: (issue: FakeIssue, by: string) => {
      const id = nextId();
      issue.comments.push({ at: time(), by, id, to: null });
      changed(issue);
      return id;
    },
    issue: (more: Partial<FakeIssue> = {}) => {
      const id = nextId();
      const one: FakeIssue = {
        comments: [],
        created: time(),
        creator: "ada",
        id,
        key: `PROJ-${id}`,
        moves: [],
        reporter: "ada",
        status: STATUSES.new,
        updated: time(),
        watchers: [],
        ...more,
      };
      issues.push(one);
      if (!behind) {
        index(one);
      }
      return one;
    },
    /** Somebody moves it to a status of this category. */
    move: (issue: FakeIssue, to: Status, by: string) => {
      const status = STATUSES[to];
      issue.moves.push({ at: time(), by, id: nextId(), to: status.id });
      changed(issue, { status });
    },
    /** The search falls behind the issues, or catches up with them. */
    searchBehind: (is: boolean) => {
      behind = is;
      if (!is) {
        for (const issue of issues) {
          index(issue);
        }
      }
    },
    /** The search still orders this issue by what it knew, but shows it as it is now. */
    showsAlready: (issue: FakeIssue) => {
      ahead.set(issue.id, issue);
    },
    /** The changelog holds an entry that is not as documented. */
    oddChangelog: () => {
      odd = true;
    },
    shortChangelogs: (size: number) => {
      movesAPage = size;
    },
    /** A change Jira moves the change time for: a field, a label. */
    touch: changed,
    watchingOff: () => {
      watching = false;
    },
  };
};
export type FakeSite = ReturnType<typeof fakeSite>;
