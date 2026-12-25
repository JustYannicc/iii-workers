// A Vercel in memory, for the event's tests and the proof on a real engine (live/): one person's
// teams and their deployments, answered as Vercel's REST reference documents: a list goes by
// creation, newest first, `since` and `until` leave out their own time, `ids` picks some, a request
// that names no team is about the default one, and every answer says when it was given. Its clock
// stands until a test moves it, or is the one it is given.
import type { Answer } from "connect/testing";

export interface Row {
  created: number;
  creator: Readonly<Record<string, string | number>>;
  customEnvironment?: { id: string; slug: string };
  readonly uid: string;
  ownerId: string;
  projectId: string | number;
  ready?: number;
  readyState: string;
  readySubstate?: string;
  target: string | null;
  errorMessage?: string;
  inspectorUrl: string;
  meta: Readonly<Record<string, string>>;
  name: string;
  url: string;
}

/** What no event, log or cursor may hold. */
export const WORDS = "words nobody else may read";

export interface FakeOptions {
  readonly clock?: (() => number) | undefined;
  /** The person's default team; null where a personal account is no team. */
  readonly defaultTeam?: string | null;
  readonly teams?: readonly string[];
  readonly user?: string;
}

export const fakeVercel = (options: FakeOptions = {}) => {
  let now = Date.parse("2026-12-20T10:00:00.000Z");
  const time = options.clock ?? (() => now);
  const teams = [...(options.teams ?? ["team_a"])];
  const user = options.user ?? "ada";
  const fallback =
    options.defaultTeam === undefined
      ? (teams[0] ?? null)
      : options.defaultTeam;
  // A personal account that is no team owns its deployments by the person's own id.
  const rows: Row[] = [];
  const odd: unknown[] = [];
  let made = 0;

  const answered = (body: Answer["body"], status = 200): Answer => ({
    body,
    headers: { date: new Date(time()).toUTCString() },
    status,
  });

  const listed = (asked: URLSearchParams) => {
    const owner = asked.get("teamId") ?? fallback ?? user;
    if (owner !== user && !teams.includes(owner)) {
      return answered({ error: { code: "forbidden", message: WORDS } }, 403);
    }
    const ids = asked.getAll("ids");
    const since = Number(asked.get("since") ?? 0);
    const until = Number(asked.get("until") ?? Number.MAX_SAFE_INTEGER);
    const size = Number(asked.get("limit") ?? 20);
    const all = rows
      .filter(
        ({ created, ownerId, uid }) =>
          ownerId === owner &&
          created > since &&
          created < until &&
          (ids.length === 0 || ids.includes(uid))
      )
      .toSorted((a, b) => b.created - a.created);
    const page = all.slice(0, size);
    return answered({
      deployments: [...(ids.length === 0 ? odd : []), ...page],
      pagination: {
        count: page.length,
        next: all.length > size ? (page.at(-1)?.created ?? null) : null,
        prev: page[0]?.created ?? null,
      },
    });
  };

  const change = (row: Row, more: Partial<Row>) => {
    Object.assign(row, more);
  };

  return {
    answer: (
      path: string,
      query: Readonly<Record<string, string>> = {}
    ): Answer => {
      // check-public: allow-next-line a placeholder base for relative paths, never fetched
      const url = new URL(path, "https://vercel.example.com");
      for (const [name, value] of Object.entries(query)) {
        url.searchParams.set(name, value);
      }
      if (url.pathname === "/v2/user") {
        return answered({ user: { defaultTeamId: fallback, name: WORDS } });
      }
      if (url.pathname === "/v2/teams") {
        return answered({
          pagination: { count: teams.length, next: null, prev: null },
          teams: teams.map((id) => ({ id, name: WORDS, slug: WORDS })),
        });
      }
      return url.pathname === "/v7/deployments"
        ? listed(url.searchParams)
        : answered({ error: { code: "not_found" } }, 404);
    },
    at: () => new Date(time()).toISOString(),
    /** Builds: a new deployment, in the first team and a preview by the person unless told. */
    build: (more: Partial<Row> = {}): Row => {
      made += 1;
      const uid = `dpl_${user}${String(made).padStart(4, "0")}`;
      const row: Row = {
        created: time(),
        creator: { email: WORDS, uid: user, username: WORDS },
        inspectorUrl: `https://vercel.com/${WORDS}`,
        meta: { githubCommitMessage: WORDS, githubCommitRef: WORDS },
        name: WORDS,
        ownerId: teams[0] ?? user,
        projectId: "prj_1",
        readyState: "BUILDING",
        target: null,
        uid,
        url: `${WORDS}.vercel.app`,
        ...more,
      };
      rows.push(row);
      return row;
    },
    cancel: (row: Row) => {
      change(row, { readyState: "CANCELED" });
    },
    fail: (row: Row) => {
      change(row, { errorMessage: WORDS, readyState: "ERROR" });
    },
    /** Built; a production build is staged until it is promoted. */
    finish: (row: Row) => {
      change(row, { ready: time(), readyState: "READY" });
      if (row.target === "production") {
        change(row, { readySubstate: "STAGED" });
      }
    },
    join: (team: string) => {
      teams.push(team);
    },
    /** Moves Vercel's clock on. */
    later: (seconds: number) => {
      now += seconds * 1000;
    },
    leave: (team: string) => {
      teams.splice(teams.indexOf(team), 1);
    },
    odd,
    promote: (row: Row) => {
      change(row, { readySubstate: "PROMOTED" });
    },
    /** One that was left out for a while is listed again. */
    putBack: (row: Row) => {
      rows.push(row);
    },
    remove: (row: Row) => {
      rows.splice(rows.indexOf(row), 1);
    },
  };
};
export type FakeVercel = ReturnType<typeof fakeVercel>;
