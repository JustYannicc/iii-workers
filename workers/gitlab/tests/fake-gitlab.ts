// A GitLab in memory, for the events' tests and the proof on a real engine (live/): merge requests,
// issues with their record of openings and closings, and pipelines, answered as GitLab's REST API
// documents and its source does: `updated_after` includes its own time, lists take page and
// per_page, /pipelines goes by a cursor in its Link header, and every answer says when it was
// given. Its clock stands until a test moves it, or is the one it is given.
import type { Answer } from "connect/testing";

export interface Person {
  readonly id: number;
  readonly name: string;
}
export interface Thing {
  author: Person;
  assignees: Person[];
  closed_at: string | null;
  closed_by: Person | null;
  confidential?: boolean;
  created_at: string;
  description: string;
  readonly id: number;
  readonly iid: number;
  merge_user?: Person | null;
  merged_at?: string | null;
  readonly project_id: number;
  reviewers?: Person[];
  state: string;
  title: string;
  updated_at: string;
}
export interface Run {
  created_at: string;
  finished_at?: string | null;
  readonly id: number;
  merge_request?: { readonly iid: number; readonly title: string };
  readonly project_id: number;
  ref: string;
  status: string;
  updated_at: string;
  readonly user: number;
}
interface StateEvent {
  readonly created_at: string;
  readonly state: string;
  readonly user: Person;
}

/** What no event, log or cursor may hold. */
export const WORDS = "words nobody else may read";
export const person = (id: number): Person => ({ id, name: `${WORDS} ${id}` });

type Query = Readonly<Record<string, string>>;

export const fakeGitLab = (clock?: () => number) => {
  let now = Date.parse("2026-12-20T10:00:00.000Z");
  const time = clock ?? (() => now);
  let made = 0;
  const mergeRequests: Thing[] = [];
  const issues: Thing[] = [];
  const pipelines: Run[] = [];
  const stateEvents = new Map<number, StateEvent[]>();
  const at = () => new Date(time()).toISOString();
  const headers = (more: Query = {}) => ({
    date: new Date(time()).toUTCString(),
    ...more,
  });
  const ok = (body: Answer["body"], more?: Query): Answer => ({
    body,
    headers: headers(more),
    status: 200,
  });

  /** GitLab's own record of openings, closings and merges. */
  const record = (each: Thing, state: string, user: Person) => {
    stateEvents.set(each.iid, [
      ...(stateEvents.get(each.iid) ?? []),
      { created_at: at(), state, user },
    ]);
  };

  const thing = (more: Partial<Thing>): Thing => {
    made += 1;
    return {
      assignees: [],
      author: person(7),
      closed_at: null,
      closed_by: null,
      created_at: at(),
      description: WORDS,
      id: 1000 + made,
      iid: made,
      project_id: 42,
      state: "opened",
      title: WORDS,
      updated_at: at(),
      ...more,
    };
  };

  const listed = (things: readonly Thing[], user: number, query: Query) => {
    const mine = things.filter((each) => {
      if (query.scope === "created_by_me") {
        return each.author.id === user;
      }
      return query.scope === "assigned_to_me"
        ? each.assignees.some(({ id }) => id === user)
        : (each.reviewers ?? []).some(
            ({ id }) => String(id) === query.reviewer_id
          );
    });
    const after = Date.parse(query.updated_after ?? "1970-01-01T00:00:00Z");
    const direction = query.sort === "asc" ? 1 : -1;
    const found = mine
      .filter((each) => !(Date.parse(each.updated_at) < after))
      .toSorted(
        (a, b) =>
          direction * (Date.parse(a.updated_at) - Date.parse(b.updated_at))
      );
    const size = Number(query.per_page ?? 20);
    const page = Number(query.page ?? 1);
    return ok(found.slice((page - 1) * size, page * size), {
      "x-next-page": found.length > page * size ? String(page + 1) : "",
      "x-per-page": String(size),
    });
  };

  const started = (user: number, query: Query) => {
    const size = Number(query.per_page ?? 20);
    const found = pipelines
      .filter(
        (each) =>
          each.user === user &&
          each.id < Number(query.cursor ?? Number.MAX_SAFE_INTEGER)
      )
      .toSorted((a, b) => b.id - a.id);
    const page = found.slice(0, size);
    const last = page.at(-1);
    return ok(
      page.map(({ user: _, ...row }) => row),
      last !== undefined && found.length > size
        ? {
            link: `<https://gitlab.example.com/api/v4/pipelines?cursor=${last.id}&per_page=${size}>; rel="next"`,
          }
        : {}
    );
  };

  return {
    answer: (user: number, path: string, query: Query = {}): Answer => {
      if (path === "/api/v4/merge_requests") {
        return listed(mergeRequests, user, query);
      }
      if (path === "/api/v4/issues") {
        return listed(issues, user, query);
      }
      if (path === "/api/v4/pipelines") {
        return started(user, query);
      }
      const iid =
        /\/(?:issues|merge_requests)\/(?<iid>\d+)\/resource_state_events$/u.exec(
          path
        )?.groups?.iid;
      return iid === undefined
        ? {
            body: { message: "404 Not Found" },
            headers: headers(),
            status: 404,
          }
        : ok(stateEvents.get(Number(iid)) ?? []);
    },
    at,
    /** Moves GitLab's clock on. */
    later: (seconds: number) => {
      now += seconds * 1000;
    },
    /** A change GitLab moves the change time for: a comment, a label. */
    touch: (each: Thing, more: Partial<Thing> = {}) => {
      Object.assign(each, more, { updated_at: at() });
    },
    record,
    merge: (each: Thing, by: Person) => {
      Object.assign(each, {
        merge_user: by,
        merged_at: at(),
        state: "merged",
        updated_at: at(),
      });
      record(each, "merged", by);
    },
    close: (each: Thing, by: Person) => {
      Object.assign(each, {
        closed_at: at(),
        closed_by: by,
        state: "closed",
        updated_at: at(),
      });
      record(each, "closed", by);
    },
    reopen: (each: Thing, by: Person) => {
      Object.assign(each, {
        closed_at: null,
        closed_by: null,
        state: "opened",
        updated_at: at(),
      });
      record(each, "reopened", by);
    },
    mergeRequest: (more: Partial<Thing> = {}) => {
      const one = thing({
        merge_user: null,
        merged_at: null,
        reviewers: [],
        ...more,
      });
      mergeRequests.push(one);
      return one;
    },
    issue: (more: Partial<Thing> = {}) => {
      const one = thing({ confidential: false, ...more });
      issues.push(one);
      return one;
    },
    pipeline: (more: Partial<Run> = {}) => {
      made += 1;
      const one: Run = {
        created_at: at(),
        finished_at: null,
        id: 9000 + made,
        project_id: 42,
        ref: WORDS,
        status: "running",
        updated_at: at(),
        user: 7,
        ...more,
      };
      pipelines.push(one);
      return one;
    },
    finish: (run: Run, status: string) => {
      Object.assign(run, { finished_at: at(), status, updated_at: at() });
    },
    remove: (each: Thing) => {
      mergeRequests.splice(mergeRequests.indexOf(each), 1);
    },
  };
};
export type FakeGitLab = ReturnType<typeof fakeGitLab>;
