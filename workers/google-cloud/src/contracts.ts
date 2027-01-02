import { serviceContract } from "connect/service-contract";
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { PageSize } from "./settings.ts";

export { ensureApis, lookAgain, statusApis } from "./apis.contracts.ts";

const { account, Failure } = serviceContract({
  id: "google-cloud",
  name: "Google",
});

const ProjectId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u)
).annotate({
  description:
    "A project ID of 6 to 30 letters, digits or hyphens, starting with a lowercase letter and ending with a letter or digit. Lowercase only.",
});
const ProjectRef = Schema.Union([
  ProjectId,
  Schema.String.check(Schema.isPattern(/^[1-9][0-9]*$/u)),
]).annotate({
  description:
    "The project ID or its numeric project number, without projects/. A domain-scoped ID such as example.com:proj is given as its number.",
});
const ServiceName = Schema.String.check(
  Schema.isPattern(/^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?\.googleapis\.com$/u)
).annotate({
  description:
    "A Google API's service name, such as drive.googleapis.com. Only googleapis.com services.",
});
const page = {
  account,
  limit: Schema.optionalKey(PageSize),
  page_token: Schema.optionalKey(Schema.NonEmptyString),
};
const next = Schema.NullOr(Schema.String).annotate({
  description: "Pass as page_token with the same arguments, or stop at null.",
});

export const ProjectName = Schema.String.check(
  Schema.isPattern(/^projects\/[1-9][0-9]*$/u)
);

export const Project = Schema.Struct({
  displayName: Schema.optionalKey(Schema.String),
  name: ProjectName,
  parent: Schema.optionalKey(Schema.String),
  projectId: Schema.String,
  state: Schema.String,
});

export const Service = Schema.Struct({
  config: Schema.optionalKey(
    Schema.Struct({
      name: Schema.String,
      title: Schema.optionalKey(Schema.String),
    })
  ),
  name: Schema.String,
  state: Schema.String,
});

const Api = Schema.Literals(["resource_manager", "service_usage"]);
const OperationName = Schema.String.check(
  Schema.isPattern(/^operations\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/u)
);
export const OperationFields = {
  name: OperationName,
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Int })),
  metadata: Schema.optionalKey(Schema.JsonObject),
  response: Schema.optionalKey(Schema.JsonObject),
};
const Operation = Schema.Struct({
  ...OperationFields,
  api: Api,
  done: Schema.Boolean.annotate({
    description:
      "When false, poll operations::get with api and name. When true, check error before using response.",
  }),
});

export const listProjects = defineFunction({
  title: "List projects",
  ...reads,
  id: "google-cloud::projects::list",
  description:
    "Searches one account's visible projects. Recent changes can take time to appear.",
  error: Failure,
  input: Schema.Struct({
    ...page,
    query: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Resource Manager search expression, such as state:ACTIVE.",
      })
    ),
  }),
  output: Schema.Struct({
    projects: Schema.Array(Project),
    next_page_token: next,
  }),
});

export const getProject = defineFunction({
  title: "Show a project",
  ...reads,
  id: "google-cloud::projects::get",
  description: "Reads the current state of one Google Cloud project.",
  error: Failure,
  input: Schema.Struct({ account, project_id: ProjectRef }),
  output: Project,
});

export const createProject = defineFunction({
  title: "Create a project",
  ...writes,
  readOnly: false,
  onBehalf: "nobody_else",
  id: "google-cloud::projects::create",
  description:
    "Starts creating a project with a globally unique, permanent ID, naming no organization or folder. Google may still place it under the organization of the account's domain: the finished operation's response says its parent. Returns the operation to poll. To create one inside a chosen organization or folder, use the Google Cloud console.",
  error: Failure,
  input: takesOnly(
    Schema.Struct({
      account,
      project_id: ProjectId,
      display_name: Schema.optionalKey(
        Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9'" !-]{4,30}$/u))
      ),
    })
  ),
  output: Operation,
});

export const getOperation = defineFunction({
  title: "Check a running change",
  ...reads,
  id: "google-cloud::operations::get",
  description:
    "Checks a project creation or service enablement operation by its original API and name.",
  error: Failure,
  input: Schema.Struct({
    account,
    api: Schema.optionalKey(
      Api.annotate({
        description:
          "Defaults to resource_manager. Use service_usage for services::enable.",
      })
    ),
    name: OperationName,
  }),
  output: Operation,
});

export const listServices = defineFunction({
  title: "List services switched on",
  ...reads,
  id: "google-cloud::services::list",
  description: "Lists the services enabled on one project.",
  error: Failure,
  input: Schema.Struct({ ...page, project_id: ProjectRef }),
  output: Schema.Struct({
    services: Schema.Array(Service),
    next_page_token: next,
  }),
});

export const getService = defineFunction({
  title: "Check whether a service is on",
  ...reads,
  id: "google-cloud::services::get",
  description:
    "Reads whether one Google API is enabled on a project: state ENABLED or DISABLED.",
  error: Failure,
  input: Schema.Struct({
    account,
    project_id: ProjectRef,
    service: ServiceName,
  }),
  output: Service,
});

export const enableServices = defineFunction({
  title: "Switch services on",
  ...writes,
  readOnly: false,
  onBehalf: "nobody_else",
  id: "google-cloud::services::enable",
  description:
    "Starts enabling one to twenty Google APIs on a project. Returns the operation to poll.",
  error: Failure,
  input: takesOnly(
    Schema.Struct({
      account,
      project_id: ProjectRef,
      services: Schema.Array(ServiceName)
        .check(Schema.isMinLength(1), Schema.isMaxLength(20), Schema.isUnique())
        .annotate({
          description: "Distinct service names such as drive.googleapis.com.",
        }),
    })
  ),
  output: Operation,
});

const Callback = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("available"),
    redirect_uri: Schema.String,
  }),
  Schema.Struct({
    state: Schema.Literals(["no_public_callback", "unknown"]),
    reason: Schema.String,
  }),
]);

export const setupOAuthClients = defineFunction({
  title: "Show how to set up Google sign-in",
  ...reads,
  id: "google-cloud::oauth-clients::setup",
  description:
    "Gives Google Sign-In Web client setup steps and the callbacks reported by Connect and mcp-client. Changes nothing.",
  input: Schema.Struct({
    project_id: ProjectId,
    client_ref: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^[a-z0-9]{1,64}$/u)).annotate({
        description:
          "The chosen Google app's client_ref from connect::clients::list. With several apps, omit it only for shared callback instructions.",
      })
    ),
    services: Schema.optionalKey(
      Schema.Array(ServiceName).check(Schema.isUnique()).annotate({
        description:
          "Product APIs to link in the API Library, in addition to Resource Manager and Service Usage.",
      })
    ),
  }),
  output: Schema.Struct({
    outcome: Schema.Literal("unavailable_by_api"),
    why: Schema.String,
    links: Schema.Struct({
      branding: Schema.String,
      audience: Schema.String,
      clients: Schema.String,
      api_credentials_page: Schema.String,
      scopes: Schema.String,
      create_client: Schema.String,
      iam: Schema.String,
      library: Schema.Array(
        Schema.Struct({ service: ServiceName, url: Schema.String })
      ),
    }),
    connect_client: Schema.Union([
      Schema.Struct({
        state: Schema.Literal("set"),
        client_id: Schema.optionalKey(Schema.String),
      }),
      Schema.Struct({
        state: Schema.Literals([
          "needed",
          "registers_itself",
          "google_suite_missing",
          "unknown",
        ]),
      }),
    ]),
    callbacks: Schema.Struct({
      connect: Callback.annotate({
        description:
          "The address to register on the Google Web client. Availability describes the URL format only.",
      }),
      connect_sign_in: Schema.optionalKey(
        Callback.annotate({
          description:
            "The address still used for sign-in when different from the registration address.",
        })
      ),
      mcp_client: Callback,
    }),
    steps: Schema.Array(Schema.String),
  }),
});
