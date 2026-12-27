// A change on its way to the pages: what a function of this worker changed or may have, or a watch saw.
// What was read before is old from that moment, whether or not a page is there to hear of it. It is told
// where every request goes to Jira (site.ts), so a new function needs no line of its own.
import { textAt, textsAt } from "atlassian";
import type { Given } from "atlassian";
import { given } from "connect/service";
import { Clock, Effect, Option, Queue, Schema } from "effect";
import { changedOn } from "item-pages";

import type { News } from "../contracts/items-change.ts";
import { deskOf } from "./desk.ts";

export const tell = (news: News) =>
  Effect.gen(function* handOver() {
    const { news: waiting, written } = yield* deskOf;
    yield* changedOn(news.host);
    written.set(news.host.toLowerCase(), yield* Clock.currentTimeMillis);
    yield* Queue.offer(waiting, news);
  });

/** What is the person's alone and on no issue: filters, dashboards, preferences, columns. */
const NOT_OF_ISSUES =
  /\/rest\/api\/3\/(?:dashboard|filter|mypreferences|user)\b/u;

export interface Request {
  readonly body?: unknown;
  readonly method: string;
  readonly params?:
    | Readonly<Record<string, boolean | number | string | undefined>>
    | undefined;
  readonly path: string;
  /** A search that is sent as a POST. */
  readonly reads?: boolean | undefined;
}

const bodyIn = Schema.decodeUnknownOption(Schema.JsonObject);
/** What of a request's body names issues: a file or a text names none. */
const sentIn = ({ body }: Request): Given =>
  Option.getOrElse(bodyIn(body), () => ({}));
const NAMES_ISSUE = ["key", "issue", "issueIdOrKey"];
const AN_ISSUE = /^(?:[a-z][a-z0-9_]*-)?[1-9]\d*$/iu;

/** The issues a request names, in its path or its body. */
const issuesIn = (request: Request) => {
  const { params = {} } = request;
  const sent = sentIn(request);
  const named = [
    ...NAMES_ISSUE.map((name) => String(params[name] ?? "")),
    textAt(sent, "inwardIssue", "key"),
    textAt(sent, "outwardIssue", "key"),
    ...textsAt(sent, "issues"),
    ...textsAt(sent, "issueIdsOrKeys"),
    ...textsAt(sent, "selectedIssueIdsOrKeys"),
  ];
  return [
    ...new Set(
      named.flatMap((one) =>
        one !== undefined && AN_ISSUE.test(one) ? [one.toUpperCase()] : []
      )
    ),
  ];
};

/** What to tell of a request once it went out; undefined for one that changes no issue. */
export const newsOf = (
  where: { readonly account: string | undefined; readonly host: string },
  request: Request
): News | undefined => {
  if (
    request.method === "GET" ||
    request.reads === true ||
    NOT_OF_ISSUES.test(request.path)
  ) {
    return;
  }

  return {
    ...given({
      account: where.account,
      project: textAt(sentIn(request), "fields", "project", "key"),
    }),
    by: "worker",
    host: where.host,
    issues: issuesIn(request),
  };
};
