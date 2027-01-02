/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a linked Vercel key, and most take `team`: one key may reach several
// teams, so which team a question is about belongs to the call, not to the account.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { vercel } from "./service.ts";

export {
  DeploymentChanged,
  deploymentChanged,
  onAccountRemoved,
} from "./event-contracts.ts";
export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** What any Vercel function can fail with. The first two say what a person has to do. */
export const { Failure } = vercel;
const { account } = vercel;
const optional = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

/**
 * A name or id that goes into a path: letters, digits, dots, dashes and underscores, as Vercel
 * spells project names, deployment ids and deployment hostnames. `.` and `..` alone would move
 * the request elsewhere, so they are refused.
 */
const PathName = (most: number) =>
  Schema.String.check(
    Schema.isPattern(
      new RegExp(`^(?!\\.{1,2}$)[A-Za-z0-9._-]{1,${most}}$`, "u")
    )
  );

const team = optional(
  Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,100}$/u)),
  "The team to ask about: its id (team_…) or its slug, from vercel::teams::list. Leave out for the key's own scope: a team-scoped key's team, or a full-account key's default team."
);
const cursor = optional(
  Schema.String.check(Schema.isMaxLength(500)),
  "next_cursor of the previous page, to read the page after it."
);
const limit = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })),
  "Most items to return, 20 unless given."
);
const NextCursor = Schema.NullOr(Schema.String).annotate({
  description: "Pass as cursor to read the next page; null on the last page.",
});
const Millis = Schema.Finite.annotate({
  description: "Milliseconds since 1970, as Vercel gives times.",
});
const project = PathName(100).annotate({
  description: "The project's id (prj_…) or its name.",
});
const deployment = PathName(253).annotate({
  description:
    "The deployment's id (dpl_…) or its address, such as my-app-abc123.vercel.app.",
});

export const User = Schema.Struct({
  defaultTeamId: Schema.NullOr(Schema.String).annotate({
    description:
      "The team a full-account key acts on when a call names no team.",
  }),
  email: Schema.String,
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
  username: Schema.String,
});
export type User = typeof User.Type;

export const Team = Schema.Struct({
  createdAt: Millis,
  id: Schema.String,
  limited: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "True when the key's sign-in does not meet the team's rules (SAML, two-factor) and only its basics are shown.",
    })
  ),
  membership: Schema.optionalKey(
    Schema.Struct({ role: Schema.optionalKey(Schema.String) })
  ),
  name: Schema.NullOr(Schema.String),
  slug: Schema.String,
});
export type Team = typeof Team.Type;

/** A deployment as a project names it: its latest one, or the one serving a target. */
export const DeploymentRef = Schema.Struct({
  createdAt: Schema.optionalKey(Millis),
  id: Schema.String,
  readyState: Schema.optionalKey(Schema.String),
  target: Schema.optionalKey(Schema.NullOr(Schema.String)),
  url: Schema.optionalKey(Schema.String),
});

/** The repository a project deploys from. */
export const GitLink = Schema.Struct({
  org: Schema.optionalKey(Schema.String),
  owner: Schema.optionalKey(Schema.String),
  productionBranch: Schema.optionalKey(Schema.String),
  repo: Schema.optionalKey(Schema.String),
  type: Schema.String.annotate({ description: "github, gitlab, bitbucket…" }),
});

export const Project = Schema.Struct({
  accountId: Schema.String.annotate({
    description: "The team or user that owns the project.",
  }),
  createdAt: Schema.optionalKey(Millis),
  framework: Schema.optionalKey(Schema.NullOr(Schema.String)),
  id: Schema.String,
  latestDeployments: Schema.optionalKey(Schema.Array(DeploymentRef)),
  link: Schema.optionalKey(GitLink),
  live: Schema.optionalKey(Schema.Boolean),
  name: Schema.String,
  nodeVersion: Schema.optionalKey(Schema.String),
  paused: Schema.optionalKey(Schema.Boolean),
  rootDirectory: Schema.optionalKey(Schema.NullOr(Schema.String)),
  targets: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(DeploymentRef)).annotate({
      description:
        "The deployment serving each environment, such as production.",
    })
  ),
  updatedAt: Schema.optionalKey(Millis),
});
export type Project = typeof Project.Type;

const Creator = Schema.Struct({
  uid: Schema.String,
  username: Schema.optionalKey(Schema.String),
});

/** The commit a deployment was built from, when it came from a repository. */
export const Commit = Schema.Struct({
  message: Schema.optionalKey(Schema.String),
  ref: Schema.optionalKey(
    Schema.String.annotate({ description: "The branch or tag." })
  ),
  sha: Schema.optionalKey(Schema.String),
});
export type Commit = typeof Commit.Type;

export const Deployment = Schema.Struct({
  alias: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "The addresses that point at it. Only when read one by one.",
    })
  ),
  commit: Schema.optionalKey(Commit),
  createdAt: Schema.optionalKey(Millis),
  creator: Schema.optionalKey(Creator),
  errorCode: Schema.optionalKey(Schema.String),
  errorMessage: Schema.optionalKey(Schema.NullOr(Schema.String)),
  errorStep: Schema.optionalKey(Schema.String),
  id: Schema.String,
  inspectorUrl: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description: "The deployment's page in Vercel's dashboard.",
    })
  ),
  name: Schema.optionalKey(Schema.String),
  projectId: Schema.optionalKey(Schema.String),
  ready: Schema.optionalKey(Millis),
  readyState: Schema.String.annotate({
    description:
      "QUEUED, INITIALIZING, BUILDING, READY, ERROR, CANCELED, BLOCKED or DELETED.",
  }),
  readySubstate: Schema.optionalKey(Schema.String),
  regions: Schema.optionalKey(Schema.Array(Schema.String)),
  source: Schema.optionalKey(Schema.String),
  target: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description: "production, another environment, or null for a preview.",
    })
  ),
  url: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description:
        "Its own address, a host name such as my-app-abc123.vercel.app.",
    })
  ),
});
export type Deployment = typeof Deployment.Type;

export const BuildEvent = Schema.Struct({
  created: Schema.optionalKey(Millis),
  level: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  type: Schema.String.annotate({
    description: "stdout, stderr, command, deployment-state, exit, fatal…",
  }),
});
export type BuildEvent = typeof BuildEvent.Type;

export const EnvVar = Schema.Struct({
  comment: Schema.optionalKey(Schema.String),
  createdAt: Schema.optionalKey(Millis),
  customEnvironmentIds: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "Custom environments it is set for, beside target.",
    })
  ),
  gitBranch: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
  key: Schema.String,
  target: Schema.Array(Schema.String).annotate({
    description:
      "The environments it is set for: production, preview, development.",
  }),
  type: Schema.String.annotate({
    description: "plain, encrypted, sensitive, system or secret.",
  }),
  updatedAt: Schema.optionalKey(Millis),
});
export type EnvVar = typeof EnvVar.Type;

export const getUser = defineFunction({
  title: "Show whose key this is",
  description:
    "Says whose the linked Vercel key is: the user's id, name, email and default team.",
  error: Failure,
  id: "vercel::user::get",
  input: Schema.Struct({ account }),
  output: User,
  readOnly: true,
});

export const listTeams = defineFunction({
  title: "List teams",
  description: "Lists the Vercel teams the key's user belongs to.",
  error: Failure,
  id: "vercel::teams::list",
  input: Schema.Struct({ account, cursor, limit }),
  output: Schema.Struct({ next_cursor: NextCursor, teams: Schema.Array(Team) }),
  readOnly: true,
});

export const listProjects = defineFunction({
  title: "List projects",
  description:
    "Lists the projects of a Vercel team, most recently updated first, optionally only those whose name contains search.",
  error: Failure,
  id: "vercel::projects::list",
  input: Schema.Struct({
    account,
    cursor,
    limit,
    search: optional(
      Schema.String.check(Schema.isMaxLength(100)),
      "Only projects whose name contains this."
    ),
    team,
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    projects: Schema.Array(Project),
  }),
  readOnly: true,
});

export const getProject = defineFunction({
  title: "Show a project",
  description:
    "Reads one Vercel project by id or name: its framework, repository, latest deployments and the deployment serving each environment.",
  error: Failure,
  id: "vercel::projects::get",
  input: Schema.Struct({ account, project, team }),
  output: Project,
  readOnly: true,
});

export const listDeployments = defineFunction({
  title: "List deployments",
  description:
    "Lists deployments of a Vercel team, newest first, optionally of one project, environment, state or branch.",
  error: Failure,
  id: "vercel::deployments::list",
  input: Schema.Struct({
    account,
    branch: optional(Schema.String, "Only deployments of this git branch."),
    cursor,
    limit,
    project: optional(
      PathName(100),
      "Only deployments of this project, by id or name."
    ),
    state: optional(
      Schema.Literals([
        "BUILDING",
        "ERROR",
        "INITIALIZING",
        "QUEUED",
        "READY",
        "CANCELED",
        "BLOCKED",
      ]),
      "Only deployments in this state."
    ),
    target: optional(
      Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,64}$/u)),
      "Only deployments for this environment, such as production or preview."
    ),
    team,
  }),
  output: Schema.Struct({
    deployments: Schema.Array(Deployment),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

export const getDeployment = defineFunction({
  title: "Show a deployment",
  description:
    "Reads one Vercel deployment by id or address: its state, error, commit and addresses.",
  error: Failure,
  id: "vercel::deployments::get",
  input: Schema.Struct({ account, deployment, team }),
  output: Deployment,
  readOnly: true,
});

export const deploymentEvents = defineFunction({
  title: "Read a build log",
  description:
    "Reads a Vercel deployment's build log, oldest line first. By default the last lines, which is where a failed build says why. A full log may have more lines in more_direction beyond the boundary timestamp.",
  error: Failure,
  id: "vercel::deployments::events",
  input: Schema.Struct({
    account,
    deployment,
    from: optional(
      Schema.Literals(["start", "end"]),
      "end (the default) reads the last lines of the log, start the first."
    ),
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 2000, minimum: 1 })),
      "Most lines to return, 200 unless given."
    ),
    team,
  }),
  output: Schema.Struct({
    boundary: Schema.optionalKey(Millis),
    events: Schema.Array(BuildEvent),
    more: Schema.Boolean,
    more_direction: Schema.optionalKey(Schema.Literals(["earlier", "later"])),
  }),
  readOnly: true,
});

export const listEnv = defineFunction({
  title: "List environment variables",
  description:
    "Lists a Vercel project's environment variables: names, kinds and environments. Their values are never returned.",
  error: Failure,
  id: "vercel::env::list",
  input: Schema.Struct({ account, project, team }),
  output: Schema.Struct({
    env: Schema.Array(EnvVar),
    hiddenProductionEnvCount: Schema.optionalKey(
      Schema.Int.annotate({
        description:
          "Production variables Vercel did not list because the key may not see them.",
      })
    ),
  }),
  readOnly: true,
});
