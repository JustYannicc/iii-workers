// The handlers of what Atlassian's OAuth API does not offer: each fails with NotOffered, saying
// why and naming the route planned for it, so a caller learns of the gap instead of meeting
// silence. The wide event names the capability.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect";

import {
  downloadAttachment,
  exportIssues,
  getReport,
  listNotifications,
  listRules,
  NotOffered,
  redactIssue,
  runRule,
  setBoardColumns,
  setLanguage,
  setRuleEnabled,
  subscribeFilter,
} from "./contracts.ts";
import type { Failure } from "./contracts.ts";

/** iii's browser worker on Jira's own page, signed in as the account. */
const BROWSER =
  "iii's browser worker on the Jira site's own page, with the account signed in to Atlassian in the browser worker's profile (a person signs in there once; nothing here signs in)";

/** An Atlassian API token, which connect sends as Basic email:token once pull request 20 is on main. */
const TOKEN =
  "an API token account of the Atlassian suite through connect (auth api_key with in: basic, which pull request 20 adds), the same functions sent with the person's API token instead of a sign-in";

const AUTOMATION =
  "Atlassian's Automation REST API (api.atlassian.com/automation/public/jira/<cloud id>/rest/v1), which refuses OAuth 2.0 and Forge apps and takes an API token";

const refuse = <I, O>(
  contract: FunctionSpec<I, O, NotOffered | typeof Failure.Type>,
  capability: string,
  reason: string,
  route: string
) =>
  implement(contract, () =>
    Effect.gen(function* refused() {
      const log = yield* EvlogLogger;
      log.set({ not_offered: capability });
      return yield* new NotOffered({ capability, reason, route });
    })
  );

export const routes = [
  refuse(
    downloadAttachment,
    "download an attachment",
    "Jira answers an attachment's content as the file's bytes, and connect passes only JSON and text on main.",
    "connect's service.download (pull request 20): GET /rest/api/3/attachment/content/<id>?redirect=false through it, the name and type from /rest/api/3/attachment/<id>."
  ),
  refuse(
    exportIssues,
    "export issues as a file",
    "Jira's export (CSV, Word, XML, printable) is served from the site's own address with a browser session, not from the REST API. The issues themselves are in jira::issues::search and jira::api::search-and-reconsile-issues-using-jql.",
    `${BROWSER}: issue search > Export.`
  ),
  refuse(
    redactIssue,
    "redact a passage",
    "Atlassian offers redaction (POST /rest/api/3/redact) to basic authentication only, not to OAuth 2.0.",
    `${TOKEN}: POST /rest/api/3/redact, then GET /rest/api/3/redact/status/<job id>.`
  ),
  refuse(
    getReport,
    "a board's report",
    "Jira Software's API lists a board's reports (jira::agile::get-reports-for-board) but not their figures; the charts are drawn from an internal API the web app uses.",
    `${BROWSER}: the board > Reports. Sprint figures can also be counted from jira::agile::get-issues-for-sprint and each issue's changelog.`
  ),
  refuse(
    setBoardColumns,
    "a board's columns",
    "Jira Software's API reads a board's configuration (jira::agile::get-configuration) but does not change it.",
    `${BROWSER}: the board > Board settings > Columns.`
  ),
  refuse(
    subscribeFilter,
    "subscribe to a filter",
    "Jira's REST API shows a filter's subscriptions (jira::api::get-filter with expand=subscriptions) but cannot add one.",
    `${BROWSER}: Filters > the filter > Subscribe.`
  ),
  refuse(
    listNotifications,
    "the notification inbox",
    "Atlassian's notification inbox (the bell) has no public API; Jira's REST API sends notifications (jira::api::notify) but does not read them.",
    `${BROWSER}: the bell in Jira's top bar.`
  ),
  refuse(
    setLanguage,
    "set the language",
    "Atlassian offers setting the language (PUT /rest/api/3/mypreferences/locale) to basic authentication only, not to OAuth 2.0. jira::api::get-locale reads it now.",
    `${TOKEN}: PUT /rest/api/3/mypreferences/locale; or ${BROWSER}: Personal settings > Language.`
  ),
  refuse(
    listRules,
    "list automation rules",
    "Jira's automation rules live in Atlassian's Automation REST API, which refuses OAuth 2.0 apps.",
    `${TOKEN}, sending to ${AUTOMATION}: POST /rule/summary, or /rule/manual/search for manual rules.`
  ),
  refuse(
    runRule,
    "run an automation rule",
    "Running a manual rule is Atlassian's Automation REST API's, which refuses OAuth 2.0 apps.",
    `${TOKEN}, sending to ${AUTOMATION}: POST /rule/manual/<rule>/invocation with the issues' ids.`
  ),
  refuse(
    setRuleEnabled,
    "turn an automation rule on or off",
    "Turning a rule on or off is Atlassian's Automation REST API's, which refuses OAuth 2.0 apps.",
    `${TOKEN}, sending to ${AUTOMATION}: PUT /rule/<rule>/state.`
  ),
] as const;
