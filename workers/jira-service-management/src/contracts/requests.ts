/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The hand-written functions: customer requests as a person sees them in the portal, with plain
// text and names. Every function takes `account`, the name of a connected Atlassian account (the
// default without it), and `site`, the Jira site Service Management runs on (the account's only
// one without it). Functions that change nothing are marked readOnly; every other one raises,
// comments, transitions or approves in a person's name.
import { Site } from "atlassian";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Failure,
  limit,
  NextStart,
  NumericId,
  RequestKey,
  site,
  start,
  text,
} from "./shared.ts";

export const Person = Schema.Struct({
  account_id: Schema.String,
  name: Schema.String,
});

export const ServiceDesk = Schema.Struct({
  id: Schema.String,
  project_key: Schema.String,
  project_name: Schema.String,
});

export const RequestType = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  id: Schema.String,
  name: Schema.String,
});

export const RequestField = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  required: Schema.Boolean,
  type: Schema.NullOr(Schema.String),
  valid_values: Schema.Array(
    Schema.Struct({ label: Schema.String, value: Schema.String })
  ),
});

/** A request as a person sees it in the portal. */
export const CustomerRequest = Schema.Struct({
  created: Schema.NullOr(Schema.String),
  fields: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      value: Schema.String.annotate({
        description: "The value as text; structured values are shown as JSON.",
      }),
    })
  ).annotate({ description: "What was asked, field by field." }),
  id: Schema.String,
  key: Schema.String,
  reporter: Schema.NullOr(Person),
  request_type_id: Schema.String,
  service_desk_id: Schema.String,
  status: Schema.NullOr(Schema.String),
  status_category: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
});
export type CustomerRequest = typeof CustomerRequest.Type;

export const Comment = Schema.Struct({
  author: Schema.NullOr(Person),
  created: Schema.NullOr(Schema.String),
  id: Schema.String,
  public: Schema.Boolean.annotate({
    description: "Seen by the customer; false for an internal note.",
  }),
  text: Schema.String,
});

export const Approval = Schema.Struct({
  can_answer: Schema.Boolean,
  decision: Schema.NullOr(
    Schema.String.annotate({ description: "approved, declined or pending." })
  ),
  id: Schema.String,
  name: Schema.String,
});

export const listSites = defineFunction({
  description:
    "Lists the sites with Jira Service Management an Atlassian account reaches, with the name, address and cloud id a call can pass as site.",
  error: Failure,
  id: "jira-service-management::sites::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ sites: Schema.Array(Site) }),
  readOnly: true,
});

export const listServiceDesks = defineFunction({
  description: "Lists the service desks the account can raise requests in.",
  error: Failure,
  id: "jira-service-management::service-desks::list",
  input: Schema.Struct({ account, limit, site, start }),
  output: Schema.Struct({
    next_start: NextStart,
    service_desks: Schema.Array(ServiceDesk),
  }),
  readOnly: true,
});

export const listRequestTypes = defineFunction({
  description:
    "Lists the request types of a service desk, optionally those matching query, for jira-service-management::requests::create.",
  error: Failure,
  id: "jira-service-management::request-types::list",
  input: Schema.Struct({
    account,
    limit,
    query: Schema.optionalKey(Schema.String),
    service_desk_id: NumericId,
    site,
    start,
  }),
  output: Schema.Struct({
    next_start: NextStart,
    request_types: Schema.Array(RequestType),
  }),
  readOnly: true,
});

export const listRequestFields = defineFunction({
  description:
    "Lists the fields a request type asks for when raising a request: which are required and the values each allows.",
  error: Failure,
  id: "jira-service-management::request-types::fields",
  input: Schema.Struct({
    account,
    request_type_id: NumericId,
    service_desk_id: NumericId,
    site,
  }),
  output: Schema.Struct({ fields: Schema.Array(RequestField) }),
  readOnly: true,
});

export const listRequests = defineFunction({
  description:
    "Lists customer requests the account can see: its own, those it takes part in, or those of its organisations; optionally open or closed only, in one service desk, or matching words.",
  error: Failure,
  id: "jira-service-management::requests::list",
  input: Schema.Struct({
    account,
    limit,
    approval_status: Schema.optionalKey(
      Schema.Literals(["MY_PENDING_APPROVAL", "MY_HISTORY_APPROVAL"]).annotate({
        description:
          "With ownership APPROVER: only those waiting for the account's answer, or those it answered.",
      })
    ),
    ownership: Schema.optionalKey(
      Schema.Literals([
        "OWNED_REQUESTS",
        "PARTICIPATED_REQUESTS",
        "ORGANIZATION",
        "ALL_ORGANIZATIONS",
        "APPROVER",
      ]).annotate({
        description:
          "Whose requests: the account's own (OWNED_REQUESTS), those it takes part in, one or all of its organisations', or those it approves (APPROVER). Without it: its own, those it takes part in, and its organisations'.",
      })
    ),
    query: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Words in the request's summary; * matches any run of characters.",
      })
    ),
    service_desk_id: Schema.optionalKey(NumericId),
    site,
    start,
    status: Schema.optionalKey(
      Schema.Literals(["OPEN_REQUESTS", "CLOSED_REQUESTS", "ALL_REQUESTS"])
    ),
  }),
  output: Schema.Struct({
    next_start: NextStart,
    requests: Schema.Array(CustomerRequest),
  }),
  readOnly: true,
});

export const getRequest = defineFunction({
  description:
    "Reads one customer request: its type, status, reporter and what was asked.",
  error: Failure,
  id: "jira-service-management::requests::get",
  input: Schema.Struct({ account, key: RequestKey, site }),
  output: CustomerRequest,
  readOnly: true,
});

export const createRequest = defineFunction({
  description:
    "Raises a customer request in a service desk, in the person's name or on behalf of a customer. jira-service-management::request-types::list and jira-service-management::request-types::fields say which types there are and what each needs.",
  error: Failure,
  id: "jira-service-management::requests::create",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(text("Plain text.")),
    fields: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Json).annotate({
        description:
          'More fields by id, as the request type\'s fields list them: {"priority": {"id": "2"}}.',
      })
    ),
    on_behalf_of: Schema.optionalKey(
      Schema.String.annotate({
        description: "The customer to raise it for, by account id.",
      })
    ),
    request_type_id: NumericId,
    service_desk_id: NumericId,
    site,
    summary: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(255)
    ),
  }),
  output: CustomerRequest,
});

export const listComments = defineFunction({
  description:
    "Lists the comments on a customer request, oldest first: public replies and, for agents, internal notes.",
  error: Failure,
  id: "jira-service-management::comments::list",
  input: Schema.Struct({
    account,
    key: RequestKey,
    limit,
    public_only: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Leave out internal notes." })
    ),
    site,
    start,
  }),
  output: Schema.Struct({
    comments: Schema.Array(Comment),
    next_start: NextStart,
  }),
  readOnly: true,
});

export const createComment = defineFunction({
  description:
    "Adds a comment to a customer request: a public reply the customer sees, or with public false an internal note for agents only.",
  error: Failure,
  id: "jira-service-management::comments::create",
  input: Schema.Struct({
    account,
    key: RequestKey,
    public: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Whether the customer sees it; true unless given.",
      })
    ),
    site,
    text: text("Plain text."),
  }),
  output: Comment,
});

export const listTransitions = defineFunction({
  description:
    "Lists the transitions a customer may take on a request now, such as resolving it: the first 50, more than any request has.",
  error: Failure,
  id: "jira-service-management::transitions::list",
  input: Schema.Struct({ account, key: RequestKey, site }),
  output: Schema.Struct({
    transitions: Schema.Array(
      Schema.Struct({ id: Schema.String, name: Schema.String })
    ),
  }),
  readOnly: true,
});

export const transitionRequest = defineFunction({
  description:
    "Moves a customer request by one of the transitions jira-service-management::transitions::list gives, optionally with a public comment.",
  error: Failure,
  id: "jira-service-management::requests::transition",
  input: Schema.Struct({
    account,
    comment: Schema.optionalKey(text("A public comment to add with the move.")),
    key: RequestKey,
    site,
    transition_id: NumericId,
  }),
  output: Schema.Struct({ key: Schema.String }),
});

export const listApprovals = defineFunction({
  description:
    "Lists the approvals of a customer request, with whether the account may answer each: the first 50, more than any request has.",
  error: Failure,
  id: "jira-service-management::approvals::list",
  input: Schema.Struct({ account, key: RequestKey, site }),
  output: Schema.Struct({ approvals: Schema.Array(Approval) }),
  readOnly: true,
});

export const answerApproval = defineFunction({
  description: "Approves or declines an approval of a customer request.",
  error: Failure,
  id: "jira-service-management::approvals::answer",
  input: Schema.Struct({
    account,
    approval_id: NumericId,
    decision: Schema.Literals(["approve", "decline"]),
    key: RequestKey,
    site,
  }),
  output: Approval,
});
