// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected PlanetScale account; without it the default account is used.
// Every function only reads and is marked `readOnly`, except creating and deleting a branch.
// The metrics and Query Insights contracts are in performance-contracts.ts.
import { Schema } from "effect";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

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

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";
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
  description: "Reads one PlanetScale database.",
  error: Failure,
  id: "planetscale::databases::get",
  input: Schema.Struct(InDatabase),
  output: Database,
  readOnly: true,
});

export const listBranches = defineFunction({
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
  description:
    "Reads one branch of a PlanetScale database: its state, cluster size, region and replicas.",
  error: Failure,
  id: "planetscale::branches::get",
  input: Schema.Struct(OnBranch),
  output: Branch,
  readOnly: true,
});

export const createBranch = defineFunction({
  description:
    "Creates a development branch of a PlanetScale database, from its default branch unless parent_branch is given. Needs an account whose sign-in granted writing branches.",
  error: Failure,
  id: "planetscale::branches::create",
  input: Schema.Struct({
    ...InDatabase,
    name: Id.annotate({ description: "The new branch's name." }),
    parent_branch: optional(Id, "The branch to branch from."),
    region: optional(
      Schema.String,
      "A region slug; the database's unless given."
    ),
  }),
  output: Branch,
});

export const deleteBranch = defineFunction({
  description:
    "Deletes one branch of a PlanetScale database, for good. Needs an account whose sign-in granted deleting branches.",
  error: Failure,
  id: "planetscale::branches::delete",
  input: Schema.Struct(OnBranch),
  output: Schema.Struct({ branch: Schema.String }),
});

export const listChanges = defineFunction({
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
  description:
    "Reads one change request of a PlanetScale branch, before and after.",
  error: Failure,
  id: "planetscale::changes::get",
  input: Schema.Struct({ ...OnBranch, id: Id }),
  output: ChangeRequest,
  readOnly: true,
});

export const listParameters = defineFunction({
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
  description:
    "Reads one role of a PlanetScale Postgres branch. Never its password.",
  error: Failure,
  id: "planetscale::roles::get",
  input: Schema.Struct({ ...OnBranch, id: Id }),
  output: Role,
  readOnly: true,
});

export const listBackups = defineFunction({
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
