// What a person can do in Jira Service Management that its REST API does not offer, or that needs
// what connect cannot carry yet. Each has its function already, under the name it keeps, so the
// gap is visible: today it fails with NotOffered, naming the route planned for it (another
// Atlassian API, an API token account through connect, or iii's browser worker on Atlassian's own
// page). When a route is built, the contract stays and only its handler changes.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { NeedsPersonApproval } from "person-approval/contract";

import {
  account,
  Failure,
  NotOffered,
  NumericId,
  site,
  text,
} from "./shared.ts";

export { NotOffered } from "./shared.ts";

/** What every refusing function shares: its failures, and a description that says it refuses. */
const refusing = (description: string) => ({
  description: `${description} Not offered yet: fails with NotOffered, which names the planned route.`,
  error: Schema.Union([Failure, NotOffered]),
});

/** What a refusing write shares beside that: what it would be once its route is built. */
const refusingWrite = (description: string, refuses: string) => ({
  ...refusing(description),
  // The one line of everything that always refuses: nobody has anything to approve there.
  approvalDescribe: "jira-service-management::refused::describe",
  error: Schema.Union([Failure, NotOffered, NeedsPersonApproval]),
  onBehalf: "sends" as const,
  refuses,
});

const Done = Schema.Struct({ done: Schema.Boolean });
const service_desk_id = NumericId.annotate({
  description: "The service desk, from service-desks::list.",
});

const CannedResponse = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  title: Schema.String,
});

export const listCannedResponses = defineFunction({
  ...refusing(
    "Lists a service desk's canned responses, the saved replies agents insert into a comment, optionally those matching query."
  ),
  id: "jira-service-management::canned-responses::list",
  input: Schema.Struct({
    account,
    query: Schema.optionalKey(Schema.String),
    service_desk_id,
    site,
  }),
  output: Schema.Struct({ responses: Schema.Array(CannedResponse) }),
  readOnly: true,
});

export const createCannedResponse = defineFunction({
  ...refusingWrite(
    "Saves a canned response for a service desk's agents.",
    "Service Management's API cannot save a reply"
  ),
  id: "jira-service-management::canned-responses::create",
  input: Schema.Struct({
    account,
    service_desk_id,
    site,
    text: text("The reply, plain text."),
    title: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: CannedResponse,
});

export const getReport = defineFunction({
  ...refusing(
    "Reads one of a service desk's reports, such as Workload, Satisfaction, Requests resolved or an SLA report, as its series over a time range."
  ),
  id: "jira-service-management::reports::get",
  input: Schema.Struct({
    account,
    from: Schema.optionalKey(
      Schema.String.annotate({ description: "ISO 8601 date." })
    ),
    report: Schema.String.annotate({
      description: "The report's name as the Reports page shows it.",
    }),
    service_desk_id,
    site,
    to: Schema.optionalKey(
      Schema.String.annotate({ description: "ISO 8601 date." })
    ),
  }),
  output: Schema.Struct({
    series: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        points: Schema.Array(
          Schema.Struct({ at: Schema.String, value: Schema.Finite })
        ),
      })
    ),
  }),
  readOnly: true,
});

const SlaGoal = Schema.Struct({
  calendar: Schema.NullOr(Schema.String),
  jql: Schema.String.annotate({ description: "Which requests it holds for." }),
  target: Schema.String.annotate({ description: "Such as 4h, or none." }),
});

export const listSlaGoals = defineFunction({
  ...refusing(
    "Lists a service desk's SLA metrics and their goals: when each starts, pauses and stops, and the target per kind of request. A request's own SLA clock is api::get-sla-information."
  ),
  id: "jira-service-management::sla-goals::list",
  input: Schema.Struct({ account, service_desk_id, site }),
  output: Schema.Struct({
    metrics: Schema.Array(
      Schema.Struct({ goals: Schema.Array(SlaGoal), name: Schema.String })
    ),
  }),
  readOnly: true,
});

export const updateSlaGoals = defineFunction({
  ...refusingWrite(
    "Replaces the goals of one SLA metric of a service desk (Project settings > SLAs).",
    "Service Management's API cannot change an SLA's goals"
  ),
  id: "jira-service-management::sla-goals::update",
  input: Schema.Struct({
    account,
    goals: Schema.Array(SlaGoal),
    metric: Schema.String,
    service_desk_id,
    site,
  }),
  output: Done,
});

export const updatePortalSettings = defineFunction({
  ...refusingWrite(
    "Changes a service desk's portal: its name, introduction and announcement (Project settings > Portal settings).",
    "Service Management's API cannot change a portal"
  ),
  id: "jira-service-management::portal-settings::update",
  input: Schema.Struct({
    account,
    announcement: Schema.optionalKey(Schema.String),
    introduction: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    service_desk_id,
    site,
  }),
  output: Done,
});

export const updateRequestType = defineFunction({
  ...refusingWrite(
    "Changes a request type: its name, description, group on the portal, and the fields its form asks for (Project settings > Request types). Creating and deleting one work now: api::create-request-type, api::delete-request-type.",
    "Service Management's API cannot change a request type"
  ),
  id: "jira-service-management::request-types::update",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Schema.String),
    fields: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          field_id: Schema.String,
          label: Schema.optionalKey(Schema.String),
          required: Schema.Boolean,
        })
      )
    ),
    group_ids: Schema.optionalKey(Schema.Array(NumericId)),
    name: Schema.optionalKey(Schema.String),
    request_type_id: NumericId,
    service_desk_id,
    site,
  }),
  output: Done,
});

export const createQueue = defineFunction({
  ...refusingWrite(
    "Adds a queue to a service desk: its name, the JQL it holds and its columns (Queues > Manage queues). Reading queues and their requests works now: api::get-queues, api::get-issues-in-queue.",
    "Service Management's API cannot make a queue"
  ),
  id: "jira-service-management::queues::create",
  input: Schema.Struct({
    account,
    columns: Schema.optionalKey(Schema.Array(Schema.String)),
    jql: Schema.String,
    name: Schema.String.check(Schema.isMinLength(1)),
    service_desk_id,
    site,
  }),
  output: Schema.Struct({ id: Schema.String }),
});

const Rule = Schema.Struct({
  enabled: Schema.Boolean,
  id: Schema.String,
  name: Schema.String,
});

export const listAutomationRules = defineFunction({
  ...refusing(
    "Lists the automation rules of the site or of one service desk's project, with whether each is on."
  ),
  id: "jira-service-management::automation-rules::list",
  input: Schema.Struct({
    account,
    project_id: Schema.optionalKey(NumericId),
    site,
  }),
  output: Schema.Struct({ rules: Schema.Array(Rule) }),
  readOnly: true,
});

export const setAutomationRule = defineFunction({
  ...refusingWrite(
    "Turns an automation rule on or off.",
    "Atlassian's automation API takes no sign-in, only an API token"
  ),
  id: "jira-service-management::automation-rules::set-state",
  input: Schema.Struct({
    account,
    enabled: Schema.Boolean,
    rule_id: Schema.String,
    site,
  }),
  output: Rule,
});

export const createCustomer = defineFunction({
  ...refusingWrite(
    "Creates a customer account by email, without inviting them to a portal. Inviting a customer to a service desk works now: api::invite-customer.",
    "Atlassian lets only an API token create a customer"
  ),
  id: "jira-service-management::customers::create",
  input: Schema.Struct({
    account,
    display_name: Schema.String.check(Schema.isMinLength(1)),
    email: Schema.String.check(Schema.isPattern(/^[^@\s]+@[^@\s]+$/u)),
    site,
  }),
  output: Schema.Struct({ account_id: Schema.String }),
});

export const addCustomers = defineFunction({
  ...refusingWrite(
    "Adds existing customers to a service desk by account id, so they can raise requests in it.",
    "Atlassian lets only an API token add a customer who has an account"
  ),
  id: "jira-service-management::customers::add",
  input: Schema.Struct({
    account,
    account_ids: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
    service_desk_id,
    site,
  }),
  output: Done,
});
