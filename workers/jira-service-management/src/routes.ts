// The handlers of what this worker cannot do yet: each fails with NotOffered, saying why and
// naming the route planned for it, so a caller learns of the gap instead of meeting silence. The
// wide event names the capability.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { refusing } from "person-approval";

import {
  addCustomers,
  createCannedResponse,
  createCustomer,
  createQueue,
  getReport,
  listAutomationRules,
  listCannedResponses,
  listSlaGoals,
  NotOffered,
  setAutomationRule,
  updatePortalSettings,
  updateRequestType,
  updateSlaGoals,
} from "./contracts/routes.ts";
import type { Failure } from "./contracts/shared.ts";
import { LOG } from "./site.ts";

/** iii's browser worker on the Service Management page, signed in as the account. */
const BROWSER =
  "iii's browser worker on Jira Service Management's own page, with the account signed in to Atlassian in the browser worker's profile (a person signs in there once; nothing here signs in)";

/**
 * An Atlassian API token account. Connect sends one as basic auth (auth.type "api_key" with in
 * "basic"), but a suite has one sign-in kind and Atlassian's is OAuth, so an Atlassian account
 * cannot yet be a token.
 */
const TOKEN =
  'a scoped Atlassian API token account, sent by connect as basic auth (auth.type "api_key" with in "basic": the email as user, the token by secret://), once connect lets an account of the Atlassian suite be such a token beside the OAuth sign-ins';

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
      log.set({ [LOG]: { not_offered: capability } });
      return yield* new NotOffered({ capability, reason, route });
    })
  );

export const routes = [
  refuse(
    listCannedResponses,
    "list canned responses",
    "Service Management's REST API has no canned responses. Atlassian's GraphQL API reads them (jiraCannedResponse.searchCannedResponses by project ARI), but documents no OAuth scope for it.",
    `Atlassian's GraphQL API at api.atlassian.com/graphql through this service once its scope is known, or ${BROWSER}: a request's comment box > Canned responses.`
  ),
  implement(
    createCannedResponse,
    refusing(
      createCannedResponse,
      notOffered(
        "save a canned response",
        "Service Management's REST API has no canned responses, and Atlassian's GraphQL API documents no way to write one.",
        `${BROWSER}: a request's comment box > Canned responses > Create.`
      ),
      () => Effect.succeed({ [LOG]: { not_offered: "save a canned response" } })
    )
  ),
  refuse(
    getReport,
    "a service desk report",
    "Service Management's reports (Workload, Satisfaction, Created vs resolved, SLA goals) have no REST API. Their inputs do: api::get-sla-information per request, api::get-feedback, and JQL counts through jira.",
    `${BROWSER}: Reports, the report's series read from the page.`
  ),
  refuse(
    listSlaGoals,
    "SLA goals",
    "Service Management's REST API reads a request's SLA clocks, not the metrics' configuration.",
    `${BROWSER}: Project settings > SLAs.`
  ),
  implement(
    updateSlaGoals,
    refusing(
      updateSlaGoals,
      notOffered(
        "change SLA goals",
        "Service Management's REST API cannot change an SLA metric's goals.",
        `${BROWSER}: Project settings > SLAs > the metric > Goals.`
      ),
      () => Effect.succeed({ [LOG]: { not_offered: "change SLA goals" } })
    )
  ),
  implement(
    updatePortalSettings,
    refusing(
      updatePortalSettings,
      notOffered(
        "change portal settings",
        "Service Management's REST API cannot change a portal's name, introduction or announcement.",
        `${BROWSER}: Project settings > Portal settings.`
      ),
      () => Effect.succeed({ [LOG]: { not_offered: "change portal settings" } })
    )
  ),
  implement(
    updateRequestType,
    refusing(
      updateRequestType,
      notOffered(
        "change a request type",
        "Service Management's REST API creates and deletes request types, but cannot change one's name, group or form fields.",
        `${BROWSER}: Project settings > Request types > the type > Request form.`
      ),
      () => Effect.succeed({ [LOG]: { not_offered: "change a request type" } })
    )
  ),
  implement(
    createQueue,
    refusing(
      createQueue,
      notOffered(
        "add a queue",
        "Service Management's REST API reads queues and their requests, but cannot make or change one.",
        `${BROWSER}: Queues > Manage queues > New queue.`
      ),
      () => Effect.succeed({ [LOG]: { not_offered: "add a queue" } })
    )
  ),
  refuse(
    listAutomationRules,
    "list automation rules",
    "Atlassian's Automation REST API (api.atlassian.com/automation/public/jira/<cloud id>/rest/v1/rule/summary) accepts only API tokens, not an OAuth sign-in.",
    `${TOKEN}, as an automation service on connect with base path /automation/public/jira/<cloud id>.`
  ),
  implement(
    setAutomationRule,
    refusing(
      setAutomationRule,
      notOffered(
        "turn an automation rule on or off",
        "Atlassian's Automation REST API (PUT /rest/v1/rule/{ruleUuid}/state) accepts only API tokens, not an OAuth sign-in.",
        `${TOKEN}, as an automation service on connect with base path /automation/public/jira/<cloud id>.`
      ),
      () =>
        Effect.succeed({
          [LOG]: { not_offered: "turn an automation rule on or off" },
        })
    )
  ),
  implement(
    createCustomer,
    refusing(
      createCustomer,
      notOffered(
        "create a customer",
        "Atlassian offers creating a customer (POST /rest/servicedeskapi/customer/skip-permission-check) to basic authentication only, so an OAuth sign-in cannot.",
        `${TOKEN}.`
      ),
      () => Effect.succeed({ [LOG]: { not_offered: "create a customer" } })
    )
  ),
  implement(
    addCustomers,
    refusing(
      addCustomers,
      notOffered(
        "add customers to a service desk",
        "Atlassian offers adding existing customers (POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/customer/skip-permission-check) to basic authentication only, so an OAuth sign-in cannot. api::invite-customer invites by email now.",
        `${TOKEN}.`
      ),
      () =>
        Effect.succeed({
          [LOG]: { not_offered: "add customers to a service desk" },
        })
    )
  ),
] as const;
