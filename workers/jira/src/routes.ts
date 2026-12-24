// The handlers of what Atlassian's OAuth API does not offer: each fails with NotOffered, saying
// why and naming the route planned for it, so a caller learns of the gap instead of meeting
// silence. The wide event names the capability.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { refusing } from "person-approval";

import {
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

/**
 * An Atlassian API token. Connect sends one as basic auth (api_key with in: basic), but a suite has
 * one sign-in kind and the Atlassian suite's is OAuth, so no Jira account can be a token yet.
 */
const TOKEN =
  "an API token account of the Atlassian suite, once connect lets a suite take either a sign-in or an API token (api_key with in: basic) per account; connect sends such a token already, but a suite has one sign-in kind and the Atlassian suite's is OAuth";

/** https://support.atlassian.com/atlassian-account/docs/manage-your-language-preferences/ */
const LANGUAGE_PAGE =
  "The person, in their Atlassian account: their avatar > Profile > Manage your account > Account preferences > Language. It holds for every Atlassian app.";

const AUTOMATION =
  "Atlassian's Automation REST API (api.atlassian.com/automation/public/jira/<cloud id>/rest/v1), which refuses OAuth 2.0 and Forge apps and takes an API token";

const notOffered = (capability: string, reason: string, route: string) => () =>
  new NotOffered({ capability, reason, route });

/** A read that refuses; a write is served by person-approval's `refusing`, by its contract. */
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
    exportIssues,
    "export issues as a file",
    "Jira's export (CSV, Word, XML, printable) is served from the site's own address with a browser session, not from the REST API. The issues themselves are in jira::issues::search and jira::api::search-and-reconsile-issues-using-jql.",
    `${BROWSER}: issue search > Export.`
  ),
  implement(
    redactIssue,
    refusing(
      redactIssue,
      notOffered(
        "redact a passage",
        "Atlassian offers redaction (POST /rest/api/3/redact) to basic authentication only, not to OAuth 2.0.",
        `${TOKEN}: POST /rest/api/3/redact, then GET /rest/api/3/redact/status/<job id>.`
      ),
      () => Effect.succeed({ not_offered: "redact a passage" })
    )
  ),
  refuse(
    getReport,
    "a board's report",
    "Jira Software's API lists a board's reports (jira::agile::get-reports-for-board) but not their figures; the charts are drawn from an internal API the web app uses.",
    `${BROWSER}: the board > Reports. Sprint figures can also be counted from jira::agile::get-issues-for-sprint-jsis and each issue's changelog.`
  ),
  implement(
    setBoardColumns,
    refusing(
      setBoardColumns,
      notOffered(
        "a board's columns",
        "Jira Software's API reads a board's configuration (jira::agile::get-configuration) but does not change it.",
        `${BROWSER}: the board > Board settings > Columns.`
      ),
      () => Effect.succeed({ not_offered: "a board's columns" })
    )
  ),
  implement(
    subscribeFilter,
    refusing(
      subscribeFilter,
      notOffered(
        "subscribe to a filter",
        "Jira's REST API shows a filter's subscriptions (jira::api::get-filter with expand=subscriptions) but cannot add one.",
        `${BROWSER}: Filters > the filter > Subscribe.`
      ),
      () => Effect.succeed({ not_offered: "subscribe to a filter" })
    )
  ),
  refuse(
    listNotifications,
    "the notification inbox",
    "Atlassian's notification inbox (the bell) has no public API; Jira's REST API sends notifications (jira::api::notify) but does not read them.",
    `${BROWSER}: the bell in Jira's top bar.`
  ),
  implement(
    setLanguage,
    refusing(
      setLanguage,
      notOffered(
        "set the language",
        "Atlassian's documentation has the address that set it (PUT /rest/api/3/mypreferences/locale) as removed since 16 February 2026. What it names instead is for whoever manages an organization's accounts. jira::api::get-locale reads the language now.",
        LANGUAGE_PAGE
      ),
      () => Effect.succeed({ not_offered: "set the language" })
    )
  ),
  refuse(
    listRules,
    "list automation rules",
    "Jira's automation rules live in Atlassian's Automation REST API, which refuses OAuth 2.0 apps.",
    `${TOKEN}, sending to ${AUTOMATION}: POST /rule/summary, or /rule/manual/search for manual rules.`
  ),
  implement(
    runRule,
    refusing(
      runRule,
      notOffered(
        "run an automation rule",
        "Running a manual rule is Atlassian's Automation REST API's, which refuses OAuth 2.0 apps.",
        `${TOKEN}, sending to ${AUTOMATION}: POST /rule/manual/<rule>/invocation with the issues' ids.`
      ),
      () => Effect.succeed({ not_offered: "run an automation rule" })
    )
  ),
  implement(
    setRuleEnabled,
    refusing(
      setRuleEnabled,
      notOffered(
        "turn an automation rule on or off",
        "Turning a rule on or off is Atlassian's Automation REST API's, which refuses OAuth 2.0 apps.",
        `${TOKEN}, sending to ${AUTOMATION}: PUT /rule/<rule>/state.`
      ),
      () => Effect.succeed({ not_offered: "turn an automation rule on or off" })
    )
  ),
] as const;
