// Trello boards in memory, for the event's tests and its proof on a real engine (live/): what was
// done on each, answered as Trello's REST reference documents its boards and actions. Actions come
// newest first, between a `since` that is included and a `before` that is not, both to the second,
// 50 unless asked for more and never more than 1,000. Names and texts are WORDS, so any that got out
// would show; every answer says when it was given.
import type { Answer, Sent } from "connect/testing";
import type { Schema } from "effect";

/** What no event, log or cursor may hold. */
export const WORDS = "words nobody else may read";

const SECOND = 1000;
const DEFAULT = 50;
const MOST = 1000;

/** A clock the test moves: Trello's, on top of `now` where one runs by itself. */
export const fakeClock = (
  now = () => Date.parse("2026-12-20T10:00:00.250Z")
) => {
  let ahead = 0;
  const time = () => now() + ahead;
  return {
    iso: () => new Date(time()).toISOString(),
    later: (seconds: number) => {
      ahead += seconds * SECOND;
    },
    time,
  };
};
type FakeClock = ReturnType<typeof fakeClock>;

let made = 0;
/** An id as Trello's are: 24 hexadecimal digits. */
export const newId = () => {
  made += 1;
  return `5${made.toString(16).padStart(23, "0")}`;
};
/** Two people at Trello. */
export const ADA = newId();
export const BOB = newId();

export interface FakeAction {
  readonly at: number;
  readonly data: Schema.JsonObject;
  /** Whether Trello does not show it yet. */
  hidden: boolean;
  readonly id: string;
  readonly idMemberCreator?: string;
  readonly type: string;
}

const named = (id: string) => ({ id, name: WORDS, shortLink: "wOrDs123" });

export const fakeBoard = (clock: FakeClock) => {
  const id = newId();
  const actions: FakeAction[] = [];
  let active: string | null = clock.iso();
  let isStill = false;
  return {
    /** Something done to a card, with what Trello says of it beside the board and the card. */
    act: (
      type: string,
      card: string,
      {
        by = BOB,
        hidden = false,
        ...data
      }: {
        readonly by?: string | undefined;
        readonly hidden?: boolean;
        readonly old?: Schema.JsonObject;
        readonly list?: Schema.JsonObject;
        readonly listAfter?: Schema.JsonObject;
        readonly listBefore?: Schema.JsonObject;
      } = {}
    ) => {
      const action: FakeAction = {
        at: clock.time(),
        data: { board: named(id), card: named(card), text: WORDS, ...data },
        hidden,
        id: newId(),
        idMemberCreator: by,
        type,
      };
      actions.push(action);
      if (!isStill) {
        active = clock.iso();
      }
      return action;
    },
    actions,
    id,
    /** A board that says nothing of its last activity, or of an old one. */
    still: (last: string | null) => {
      isStill = true;
      active = last;
    },
    summary: () => ({ dateLastActivity: active, id, name: WORDS }),
  };
};
export type FakeBoard = ReturnType<typeof fakeBoard>;

const shown = ({ at, data, id, idMemberCreator, type }: FakeAction) => ({
  data,
  date: new Date(at).toISOString(),
  id,
  idMemberCreator,
  type,
});

/** What Trello answers a request about these boards. */
export const answerFor = (
  boards: readonly FakeBoard[],
  clock: FakeClock,
  { path, query = {} }: Sent
): Answer => {
  const headers = { date: new Date(clock.time()).toUTCString() };
  if (path === "/1/members/me/boards") {
    return {
      body: boards.map((board) => board.summary()),
      headers,
      status: 200,
    };
  }
  const board = boards.find(({ id }) => path === `/1/boards/${id}/actions`);
  if (board === undefined) {
    return { body: null, headers, status: 404 };
  }
  const since = Date.parse(query.since ?? "1970-01-01T00:00:00Z");
  const before = Date.parse(query.before ?? "9999-01-01T00:00:00Z");
  const types = (query.filter ?? "").split(",");
  return {
    body: board.actions
      .filter(
        ({ at, hidden, type }) =>
          !hidden && at >= since && at < before && types.includes(type)
      )
      .toSorted((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1))
      .slice(0, Math.min(Number(query.limit ?? DEFAULT), MOST))
      .map(shown),
    headers,
    status: 200,
  };
};
