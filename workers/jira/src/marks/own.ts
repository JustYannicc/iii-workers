// What is the person's alone: stars, their own preferences and columns, what they watch. These run.
import { textAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import type { Site } from "../names/reads.ts";
import { service } from "../service.ts";
import { API } from "../site.ts";
import type { JiraMarks } from "./refusing.ts";

const PRIVATE = "user.default.share.private";

/** The one preference that shows others something: whether new filters start out private. */
const notTheSharing = (given: Given) =>
  textAt(given, "key") === PRIVATE
    ? `${PRIVATE} decides whether others see the person's new filters; they change it in Jira`
    : undefined;

const NOT_FOUND = 404;

/** A preference as it is, null when there is none. */
const preference = (given: Given, at: Site) =>
  at
    .send({
      method: "GET",
      path: `${API}/mypreferences`,
      query: { key: textAt(given, "key") ?? "" },
    })
    .pipe(
      service.as(Schema.Json),
      Effect.catchTag("ServiceRefused", (refused) =>
        refused.status === NOT_FOUND
          ? Effect.succeed(null)
          : Effect.fail(refused)
      )
    );

/** The columns of the person's own issue lists as they are. */
const columnsNow = (_given: Given, at: Site) =>
  at
    .send({ method: "GET", path: `${API}/user/columns` })
    .pipe(service.as(Schema.Json));

const NOBODY_ELSES = "with it a Jira admin changes somebody else's";

export const own: JiraMarks = {
  "api::delete-favourite-for-filter": {
    mark: "nobody_else",
    takes: ["id"],
    why: "Only the person's own list of stars; the filter stays.",
  },
  "api::export-archived-issues": {
    mark: "nobody_else",
    takes: [
      "body.archivedBy",
      "body.archivedDateRange.dateAfter",
      "body.archivedDateRange.dateBefore",
      "body.issueTypes",
      "body.projects",
      "body.reporters",
    ],
    why: "Changes nothing; Jira mails the list to the account that asked, and to nobody else.",
  },
  "api::remove-preference": {
    before: preference,
    mark: "nobody_else",
    refusedFor: notTheSharing,
    takes: ["key"],
    why: "Puts one of the person's own preferences back to its default.",
  },
  "api::reset-user-columns": {
    before: columnsNow,
    mark: "nobody_else",
    takes: [],
    why: "Only the columns of the person's own lists.",
    without: { accountId: NOBODY_ELSES },
  },
  "api::set-favourite-for-filter": {
    mark: "nobody_else",
    takes: ["id"],
    why: "Only the person's own list of stars; others see a count, not whose.",
  },
  "api::set-preference": {
    before: preference,
    mark: "nobody_else",
    refusedFor: notTheSharing,
    takes: ["body", "key"],
    why: "One of the person's own preferences.",
  },
  "api::set-user-columns": {
    before: columnsNow,
    mark: "nobody_else",
    takes: ["form.columns"],
    why: "Only the columns of the person's own lists.",
    without: { accountId: NOBODY_ELSES },
  },
  "api::submit-bulk-unwatch": {
    mark: "nobody_else",
    takes: ["body.selectedIssueIdsOrKeys"],
    why: "Only what the person themselves is told about.",
  },
  "api::submit-bulk-watch": {
    mark: "nobody_else",
    takes: ["body.selectedIssueIdsOrKeys"],
    why: "Only what the person themselves is told about.",
  },
};
