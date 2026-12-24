// Worklogs: list and add, their comments as plain text. The comment never goes on the wide event;
// the issue, the worklog's id and the seconds logged do.
import { fromAdf } from "atlassian";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { addWorklog, listWorklogs } from "./contracts.ts";
import type { Worklog } from "./contracts.ts";
import { addWorklogAsked } from "./contracts/asked.ts";
import { personOf, User } from "./jira-shapes.ts";
import { textToAdf } from "./rich-text.ts";
import { service } from "./service.ts";
import { below, pageOf, siteOf } from "./site.ts";

const RawWorklog = Schema.Struct({
  author: Schema.optionalKey(User),
  comment: Schema.optionalKey(Schema.Unknown),
  id: Schema.String,
  started: Schema.String,
  timeSpent: Schema.optionalKey(Schema.String),
  timeSpentSeconds: Schema.optionalKey(Schema.Int),
});

const worklogOf = (raw: typeof RawWorklog.Type): Worklog => ({
  author: personOf(raw.author),
  comment: fromAdf(raw.comment) ?? null,
  id: raw.id,
  started: raw.started,
  time_spent: raw.timeSpent ?? "",
  time_spent_seconds: raw.timeSpentSeconds ?? 0,
});

/** An instant as Jira takes a worklog's start: milliseconds and an offset without a colon. */
export const jiraInstant = (instant: Date) =>
  instant.toISOString().replace("Z", "+0000");

export const listWorklogsLive = implement(listWorklogs, (input) =>
  Effect.gen(function* listWorklogsHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { issue: input.key });
    const startAt = input.start_at ?? 0;
    const page = yield* at
      .send({
        method: "GET",
        ...below(at.issue(input.key), "/worklog"),
        query: { maxResults: yield* pageOf(input.limit), startAt },
      })
      .pipe(
        service.as(
          Schema.Struct({
            total: Schema.optionalKey(Schema.Int),
            worklogs: Schema.Array(RawWorklog),
          })
        )
      );
    const next = startAt + page.worklogs.length;
    log.set({ jira: { worklogs: page.worklogs.length } });
    return {
      next_start_at:
        page.worklogs.length > 0 && next < (page.total ?? 0) ? next : null,
      worklogs: page.worklogs.map(worklogOf),
    };
  })
);

export const addWorklogLive = implement(addWorklog, (input) =>
  Effect.gen(function* addWorklogHandler() {
    yield* requirePersonApproval(addWorklog);
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { issue: input.key });
    yield* addWorklogAsked.heldTo(input, at);
    const started =
      input.started === undefined ? new Date() : new Date(input.started);
    const added = yield* at
      .send({
        body: {
          ...(input.comment === undefined
            ? {}
            : { comment: textToAdf(input.comment) }),
          started: jiraInstant(started),
          timeSpent: input.time_spent.trim(),
        },
        method: "POST",
        ...below(at.issue(input.key), "/worklog"),
        query: { adjustEstimate: input.adjust_estimate ?? "auto" },
      })
      .pipe(service.as(RawWorklog));
    log.set({
      jira: { seconds: added.timeSpentSeconds ?? 0, worklog: added.id },
    });
    return worklogOf(added);
  })
);
