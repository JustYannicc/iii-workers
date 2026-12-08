import type { Answer, Request } from "atlassian/stand-in";
// More of the fake Jira, for what the generated functions and the worklog functions reach:
// worklogs, watchers and attachments on an issue, and a board's sprints from Jira Software. Paths
// are under the site's prefix (/ex/jira/<cloud id>), so both /rest/api/3 and /rest/agile/1.0
// are here; fake-jira.ts tries these before its own.
import { Schema } from "effect";

interface Issue {
  readonly id: string;
  readonly key: string;
}
interface StoredWorklog {
  readonly comment?: unknown;
  readonly id: string;
  readonly started: string;
  readonly timeSpent: string;
  readonly timeSpentSeconds: number;
}

const ME = { accountId: "u-1", displayName: "Ada Example" };
const ok = (body: unknown, status = 200): Answer => ({ body, status });
const empty: Answer = { body: null, status: 204 };
const notFound: Answer = {
  body: {
    errorMessages: [
      "Issue does not exist or you do not have permission to see it.",
    ],
    errors: {},
  },
  status: 404,
};
const invalid = (message: string): Answer => ({
  body: { errorMessages: [message], errors: {} },
  status: 400,
});

const WorklogBody = Schema.Struct({
  comment: Schema.optionalKey(Schema.Unknown),
  started: Schema.String,
  timeSpent: Schema.String,
});

// Jira's units for a time spent: a working day of 8 hours, a week of 5 days.
const UNIT: Readonly<Record<string, number>> = {
  d: 8 * 3600,
  h: 3600,
  m: 60,
  w: 5 * 8 * 3600,
};
const secondsOf = (spent: string) =>
  [...spent.matchAll(/(?<n>\d+(?:\.\d+)?)\s*(?<unit>[wdhm])/gu)].reduce(
    (total, match) =>
      total + Number(match.groups?.n) * (UNIT[match.groups?.unit ?? ""] ?? 0),
    0
  );

/** The fake's state for these routes, and its answer: undefined when no route matches. */
export const fakeJiraMore = (issues: ReadonlyMap<string, Issue>) => {
  const worklogs = new Map<string, StoredWorklog[]>();
  const watchers = new Map<string, Set<string>>();
  const attachments: { id: string; issue: string; filename: string }[] = [];
  /** What each request asked about the started time, as Jira received it. */
  const started: string[] = [];
  let next = 500;

  type Route = (
    issue: Issue | undefined,
    request: Request,
    rest: string
  ) => Answer;
  const onIssue =
    (route: (issue: Issue, request: Request) => Answer): Route =>
    (issue, request) =>
      issue === undefined ? notFound : route(issue, request);

  const listWorklogs = onIssue((issue, { query }) => {
    const all = worklogs.get(issue.id) ?? [];
    const start = Number(query?.startAt ?? "0");
    const size = Number(query?.maxResults ?? "5000");
    return ok({
      maxResults: size,
      startAt: start,
      total: all.length,
      worklogs: all
        .slice(start, start + size)
        .map((each) => ({ ...each, author: ME, issueId: issue.id })),
    });
  });

  const addWorklog = onIssue((issue, { body }) => {
    const ask = Schema.decodeUnknownOption(WorklogBody)(body);
    if (ask._tag === "None") {
      return invalid("Worklog must have a time spent and a start.");
    }
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{4}$/u.test(
        ask.value.started
      )
    ) {
      return invalid("Could not parse the started date.");
    }
    started.push(ask.value.started);
    const added: StoredWorklog = {
      ...(ask.value.comment === undefined
        ? {}
        : { comment: ask.value.comment }),
      id: String(next),
      started: ask.value.started,
      timeSpent: ask.value.timeSpent,
      timeSpentSeconds: secondsOf(ask.value.timeSpent),
    };
    next += 1;
    worklogs.set(issue.id, [...(worklogs.get(issue.id) ?? []), added]);
    return ok({ ...added, author: ME, issueId: issue.id }, 201);
  });

  const watchersOf = (issue: Issue) => {
    const found = watchers.get(issue.id) ?? new Set<string>();
    watchers.set(issue.id, found);
    return found;
  };

  const ISSUE = String.raw`^\/rest\/api\/3\/issue\/(?<issue>[^/]+)`;
  const routes: readonly (readonly [string, RegExp, Route])[] = [
    ["GET", new RegExp(`${ISSUE}/worklog$`, "u"), listWorklogs],
    ["POST", new RegExp(`${ISSUE}/worklog$`, "u"), addWorklog],
    [
      "GET",
      new RegExp(`${ISSUE}/watchers$`, "u"),
      onIssue((issue) =>
        ok({
          isWatching: watchersOf(issue).has(ME.accountId),
          watchCount: watchersOf(issue).size,
          watchers: [...watchersOf(issue)].map((accountId) => ({
            accountId,
          })),
        })
      ),
    ],
    [
      "POST",
      new RegExp(`${ISSUE}/watchers$`, "u"),
      onIssue((issue, { body }) => {
        if (typeof body !== "string" || body === "") {
          return invalid("Give the watcher's account id.");
        }
        watchersOf(issue).add(body);
        return empty;
      }),
    ],
    [
      "POST",
      new RegExp(`${ISSUE}/attachments$`, "u"),
      onIssue((issue) => {
        const added = {
          filename: "upload",
          id: String(next),
          issue: issue.key,
        };
        next += 1;
        attachments.push(added);
        return ok([{ filename: added.filename, id: added.id }]);
      }),
    ],
    [
      "GET",
      /^\/rest\/agile\/1\.0\/board\/1\/sprint$/u,
      () =>
        ok({
          isLast: true,
          maxResults: 50,
          startAt: 0,
          values: [
            { id: 7, name: "Sprint 7", originBoardId: 1, state: "active" },
            { id: 8, name: "Sprint 8", originBoardId: 1, state: "future" },
          ],
        }),
    ],
  ];

  /** The answer to a path under the site's prefix, or undefined when it is not one of these. */
  const answer = (request: Request, rest: string): Answer | undefined => {
    for (const [method, pattern, route] of routes) {
      const match = pattern.exec(rest);
      if (method === request.method && match !== null) {
        const key = decodeURIComponent(match.groups?.issue ?? "");
        return route(issues.get(key), request, rest);
      }
    }
    return undefined;
  };

  return { answer, attachments, started, watchers, worklogs };
};
