// What is the person's alone: stars, their own preferences and columns, what they watch. These run.
import { textAt, textsAt } from "atlassian";
import type { Given } from "atlassian";

import { whatItIs } from "../before.ts";
import { lacks } from "../lacks.ts";
import { API } from "../site.ts";
import type { JiraMarks } from "./refusing.ts";

const PRIVATE = "user.default.share.private";
const PUTS_BACK = "jira::api::reset-user-columns puts them back to Jira's own";

/**
 * The preferences Atlassian's document names, but for PRIVATE, spelt as it spells them:
 * https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-myself/#api-rest-api-3-mypreferences-put
 * Nobody says whether Jira takes a name in another spelling for the same one, so no other is sent.
 */
const PREFERENCES = [
  "jira.user.locale",
  "jira.user.timezone",
  "user.autowatch.disabled",
  "user.keyboard.shortcuts.disabled",
  "user.notifications.assignee",
  "user.notifications.mentions",
  "user.notifications.mimetype",
  "user.notifications.reporter",
  "user.notifications.watcher",
  "user.notifiy.own.changes",
];

const preferenceNames = () => [...PREFERENCES, PRIVATE];

/** Why a preference is refused: the one that shows others something, and any that is not known. */
const notTheirs = (given: Given) => {
  const key = textAt(given, "key") ?? "";
  if (key === PRIVATE) {
    return `${PRIVATE} decides whether others see the person's new filters; they change it in Jira`;
  }
  return PREFERENCES.includes(key)
    ? undefined
    : `"…" is no preference Atlassian's document names. Written exactly so, there is: ${PREFERENCES.join(", ")}`;
};

/** A preference as it is, null when there is none. */
const preference = whatItIs((at, given) =>
  at.send({
    method: "GET",
    path: `${API}/mypreferences`,
    query: { key: textAt(given, "key") ?? "" },
  })
);

/** The columns of the person's own issue lists as they are. */
const columnsNow = whatItIs((at) =>
  at.send({ method: "GET", path: `${API}/user/columns` })
);

const NOBODY_ELSES = "with it a Jira admin changes somebody else's";

export const own: JiraMarks = {
  "api::delete-favourite-for-filter": {
    keeps:
      "The filter stays, and jira::api::set-favourite-for-filter puts the star back.",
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
    inputNames: preferenceNames,
    keeps:
      "The answer has the old value as before, and jira::api::set-preference puts it back.",
    mark: "nobody_else",
    note: "Takes the keys jira::api::set-preference takes.",
    refusedFor: notTheirs,
    takes: ["key"],
    why: "Puts one of the person's own preferences back to its default.",
  },
  "api::reset-user-columns": {
    before: columnsNow,
    keeps:
      "The answer has the old columns as before, and jira::api::set-user-columns puts them back.",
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
    inputNames: preferenceNames,
    mark: "nobody_else",
    note: `Takes only the preferences Atlassian's document names, written exactly so: ${PREFERENCES.join(", ")}.`,
    refusedFor: notTheirs,
    takes: ["body", "key"],
    why: "One of the person's own preferences.",
  },
  "api::set-user-columns": {
    before: columnsNow,
    mark: "nobody_else",
    // Jira takes every column away for a call that names none.
    refusedFor: (given) =>
      lacks("form.columns", `has to name a column; ${PUTS_BACK}`)(given) ??
      (textsAt(given, "form", "columns").some((name) => name.trim() === "")
        ? `form.columns has to name each column; ${PUTS_BACK}`
        : undefined),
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
