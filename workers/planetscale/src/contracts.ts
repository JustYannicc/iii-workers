import { Id } from "connect/service";
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected PlanetScale account; without it the default account is used.
// Every function only reads and is marked `readOnly`, except creating and deleting a branch.
// The metrics and Query Insights contracts are in performance-contracts.ts.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { asked } from "person-approval/line";

import {
  account,
  Failure,
  InDatabase,
  NextPage,
  OnBranch,
  optional,
  organization,
  page,
  perPage,
} from "./fields.ts";
import { createBranchLine, deleteBranchLine } from "./lines.ts";
import {
  Backup,
  Branch,
  ChangeRequest,
  ClusterSize,
  Database,
  DeployRequest,
  Organization,
  Parameter,
  Role,
} from "./schemas.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { Failure } from "./fields.ts";
// Every contract is reachable from here, as tooling that reads a worker's contracts expects.
export {
  getInstantMetrics,
  getMetrics,
  getQueryMetrics,
  listQueries,
  listQueryErrors,
} from "./performance-contracts.ts";

export const listOrganizations = defineFunction({
  title: "List organizations",
  description:
    "Lists the PlanetScale organizations the account can see. Their names are what the other functions take as organization.",
  error: Failure,
  id: "planetscale::organizations::list",
  input: Schema.Struct({ account, page, per_page: perPage }),
  output: Schema.Struct({
    next_page: NextPage,
    organizations: Schema.Array(Organization),
  }),
  readOnly: true,
});

export const listDatabases = defineFunction({
  title: "List databases",
  description: "Lists the databases of a PlanetScale organization.",
  error: Failure,
  id: "planetscale::databases::list",
  input: Schema.Struct({
    account,
    organization,
    page,
    per_page: perPage,
    q: optional(Schema.String, "Only databases whose name contains this."),
  }),
  output: Schema.Struct({
    databases: Schema.Array(Database),
    next_page: NextPage,
  }),
  readOnly: true,
});

export const getDatabase = defineFunction({
  title: "Show a database",
  description: "Reads one PlanetScale database.",
  error: Failure,
  id: "planetscale::databases::get",
  input: Schema.Struct(InDatabase),
  output: Database,
  readOnly: true,
});

export const listBranches = defineFunction({
  title: "List branches",
  description: "Lists the branches of a PlanetScale database.",
  error: Failure,
  id: "planetscale::branches::list",
  input: Schema.Struct({
    ...InDatabase,
    page,
    per_page: perPage,
    production: optional(
      Schema.Boolean,
      "Only production branches (true) or only development branches (false)."
    ),
    q: optional(Schema.String, "Only branches whose name contains this."),
  }),
  output: Schema.Struct({
    branches: Schema.Array(Branch),
    next_page: NextPage,
  }),
  readOnly: true,
});

export const getBranch = defineFunction({
  title: "Show a branch",
  description:
    "Reads one branch of a PlanetScale database: its state, cluster size, region and replicas.",
  error: Failure,
  id: "planetscale::branches::get",
  input: Schema.Struct(OnBranch),
  output: Branch,
  readOnly: true,
});

/** The branch is not what the person read, so nothing was deleted. */
export class NotAsApproved extends Schema.TaggedError<NotAsApproved>()(
  "NotAsApproved",
  { branch: Schema.String, production: Schema.Boolean }
) {
  override get message() {
    return `Nothing was deleted: ${this.branch} is a ${this.production ? "production" : "development"} branch now. Read it again with planetscale::branches::get and ask with what it says.`;
  }
}

/** The input of createBranch, and the line the person reads. */
export const newBranch = asked(
  Schema.Struct({
    ...InDatabase,
    name: Id.annotate({ description: "The new branch's name." }),
    parent_branch: optional(Id, "The branch to branch from."),
    region: optional(
      Schema.String,
      "A region slug; the database's unless given."
    ),
  }),
  createBranchLine
);

export const createBranch = defineFunction({
  title: "Create a branch",
  approvalDescribe: describeId({ id: "planetscale::branches::create" }),
  description:
    "Creates a development branch of a PlanetScale database, from its default branch unless parent_branch is given. PlanetScale can bill a branch for as long as it exists, so it runs only on the person's approval of exactly this call (NeedsPersonApproval otherwise). Needs an account whose sign-in granted writing branches.",
  error: Schema.Union([...Failure.members, NeedsPersonApproval]),
  id: "planetscale::branches::create",
  onBehalf: "spends",
  input: newBranch.input,
  output: Branch,
});
export const describeCreateBranch = describeContract({
  ...createBranch,
  input: newBranch.described,
});

/** The input of deleteBranch, and the line the person reads. */
export const branchDeletion = asked(
  Schema.Struct({
    ...OnBranch,
    production: Schema.Boolean.annotate({
      description:
        "Whether it is a production branch, from planetscale::branches::get.",
    }),
  }),
  deleteBranchLine
);

export const deleteBranch = defineFunction({
  title: "Delete a branch",
  approvalDescribe: describeId({ id: "planetscale::branches::delete" }),
  description:
    "Deletes one branch of a PlanetScale database with its data and access to its backups, for good and for everyone who uses it. It runs only on the person's approval of exactly this call (NeedsPersonApproval otherwise), and does nothing when the branch is production and the call says it is not, or the other way round (NotAsApproved). Needs an account whose sign-in granted deleting branches.",
  error: Schema.Union([...Failure.members, NeedsPersonApproval, NotAsApproved]),
  id: "planetscale::branches::delete",
  // Others work on the database too.
  onBehalf: "sends",
  input: branchDeletion.input,
  output: Schema.Struct({ branch: Schema.String }),
});

export const describeDeleteBranch = describeContract({
  ...deleteBranch,
  input: branchDeletion.described,
});

export const listChanges = defineFunction({
  title: "List changes to a branch",
  description:
    "Lists the change requests of a PlanetScale branch: resizes, replica, version and parameter changes.",
  error: Failure,
  id: "planetscale::changes::list",
  input: Schema.Struct({ ...OnBranch, page, per_page: perPage }),
  output: Schema.Struct({
    changes: Schema.Array(ChangeRequest),
    next_page: NextPage,
  }),
  readOnly: true,
});

export const getChange = defineFunction({
  title: "Show a change to a branch",
  description:
    "Reads one change request of a PlanetScale branch, before and after.",
  error: Failure,
  id: "planetscale::changes::get",
  input: Schema.Struct({ ...OnBranch, id: Id }),
  output: ChangeRequest,
  readOnly: true,
});

export const listParameters = defineFunction({
  title: "List database parameters",
  description:
    "Lists a PlanetScale Postgres branch's cluster parameters (Postgres, PgBouncer, Patroni) with their values.",
  error: Failure,
  id: "planetscale::parameters::list",
  input: Schema.Struct({
    ...OnBranch,
    internal: optional(
      Schema.Boolean,
      "Only parameters that cannot be changed (true), or only those that can (false)."
    ),
  }),
  output: Schema.Struct({ parameters: Schema.Array(Parameter) }),
  readOnly: true,
});

export const listRoles = defineFunction({
  title: "List roles",
  description:
    "Lists the roles of a PlanetScale Postgres branch. Never their passwords.",
  error: Failure,
  id: "planetscale::roles::list",
  input: Schema.Struct({
    ...OnBranch,
    page,
    per_page: perPage,
    q: optional(
      Schema.String,
      "Only roles whose name or user name contains this."
    ),
  }),
  output: Schema.Struct({
    next_page: NextPage,
    roles: Schema.Array(Role),
  }),
  readOnly: true,
});

export const getRole = defineFunction({
  title: "Show a role",
  description:
    "Reads one role of a PlanetScale Postgres branch. Never its password.",
  error: Failure,
  id: "planetscale::roles::get",
  input: Schema.Struct({ ...OnBranch, id: Id }),
  output: Role,
  readOnly: true,
});

export const listBackups = defineFunction({
  title: "List backups",
  description: "Lists the backups of a PlanetScale branch, newest first.",
  error: Failure,
  id: "planetscale::backups::list",
  input: Schema.Struct({
    ...OnBranch,
    page,
    per_page: perPage,
    state: optional(
      Schema.Literals([
        "pending",
        "running",
        "success",
        "failed",
        "canceled",
        "ignored",
      ]),
      "Only backups in this state."
    ),
  }),
  output: Schema.Struct({
    backups: Schema.Array(Backup),
    next_page: NextPage,
  }),
  readOnly: true,
});

export const listDeployRequests = defineFunction({
  title: "List deploy requests",
  description:
    "Lists the deploy requests (schema changes) of a PlanetScale database. Needs an account whose sign-in granted reading deploy requests.",
  error: Failure,
  id: "planetscale::deploy-requests::list",
  input: Schema.Struct({
    ...InDatabase,
    branch: optional(Id, "Only those from this branch."),
    into_branch: optional(Id, "Only those into this branch."),
    page,
    per_page: perPage,
    state: optional(
      Schema.Literals(["open", "closed", "deployed"]),
      "Only these."
    ),
  }),
  output: Schema.Struct({
    deploy_requests: Schema.Array(DeployRequest),
    next_page: NextPage,
  }),
  readOnly: true,
});

export const getDeployRequest = defineFunction({
  title: "Show a deploy request",
  description:
    "Reads one deploy request of a PlanetScale database by its number. Needs an account whose sign-in granted reading deploy requests.",
  error: Failure,
  id: "planetscale::deploy-requests::get",
  input: Schema.Struct({
    ...InDatabase,
    number: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description: "The deploy request's number, as in the address #12.",
    }),
  }),
  output: DeployRequest,
  readOnly: true,
});

export const listClusterSizes = defineFunction({
  title: "List sizes and prices",
  description:
    "Lists the cluster sizes a PlanetScale organization can use, with prices when rates is true.",
  error: Failure,
  id: "planetscale::cluster-sizes::list",
  input: Schema.Struct({
    account,
    engine: optional(
      Schema.Literals(["mysql", "postgresql", "neki"]),
      "For this engine, mysql unless given."
    ),
    organization,
    rates: optional(Schema.Boolean, "Include each size's price."),
    region: optional(Schema.String, "Prices for this region slug."),
  }),
  output: Schema.Struct({ sizes: Schema.Array(ClusterSize) }),
  readOnly: true,
});
