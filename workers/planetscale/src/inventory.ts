import { given } from "connect/service";
// The handlers for what an account has: organizations, databases, branches and what hangs off a
// branch (change requests, parameters, roles, backups), deploy requests and cluster sizes. Each
// is one request through connect, decoded with the contract's schema.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  newBranch,
  branchDeletion,
  createBranch,
  deleteBranch,
  describeCreateBranch,
  describeDeleteBranch,
  getBranch,
  getChange,
  getDatabase,
  getDeployRequest,
  getRole,
  listBackups,
  listBranches,
  listChanges,
  listClusterSizes,
  listDatabases,
  listDeployRequests,
  listOrganizations,
  listParameters,
  listRoles,
  NotAsApproved,
} from "./contracts.ts";
import {
  branches,
  branchOf,
  clusterSizes,
  databaseOf,
  databases,
  deployRequestOf,
  deployRequests,
  organizations,
  underBranch,
} from "./paths.ts";
import { lister, note, reader } from "./request.ts";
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
import { planetscale } from "./service.ts";

const organizationPage = lister(Organization);
const databasePage = lister(Database);
const branchPage = lister(Branch);
const changePage = lister(ChangeRequest);
const rolePage = lister(Role);
const backupPage = lister(Backup);
const deployRequestPage = lister(DeployRequest);
const readDatabase = reader(Database);
const readBranch = reader(Branch);
const readChange = reader(ChangeRequest);
const readRole = reader(Role);
const readDeployRequest = reader(DeployRequest);
// These two come as a bare list, not a page.
const readParameters = reader(Schema.Array(Parameter));
const readClusterSizes = reader(Schema.Array(ClusterSize));

export const listOrganizationsLive = implement(
  listOrganizations,
  ({ account, ...query }) =>
    organizationPage({ account, at: organizations(), query, where: {} }).pipe(
      Effect.map(({ items, next_page }) => ({
        next_page,
        organizations: items,
      }))
    )
);

export const listDatabasesLive = implement(
  listDatabases,
  ({ account, organization, ...query }) =>
    databasePage({
      account,
      at: databases({ organization }),
      query,
      where: { organization },
    }).pipe(
      Effect.map(({ items, next_page }) => ({ databases: items, next_page }))
    )
);

export const getDatabaseLive = implement(getDatabase, ({ account, ...where }) =>
  readDatabase({ account, at: databaseOf(where), where })
);

export const listBranchesLive = implement(
  listBranches,
  ({ account, organization, database, ...query }) =>
    branchPage({
      account,
      at: branches({ database, organization }),
      query,
      where: { database, organization },
    }).pipe(
      Effect.map(({ items, next_page }) => ({ branches: items, next_page }))
    )
);

export const getBranchLive = implement(getBranch, ({ account, ...where }) =>
  readBranch({ account, at: branchOf(where), where })
);

export const createBranchLive = implement(
  createBranch,
  ({ account, organization, database, ...fields }) =>
    Effect.gen(function* createBranchHandler() {
      yield* requirePersonApproval(createBranch);
      yield* note({ branch: fields.name, database, organization });
      return yield* planetscale
        .send({
          account,
          body: given(fields),
          method: "POST",
          ...branches({ database, organization }),
        })
        .pipe(planetscale.as(Branch));
    })
);

// PlanetScale answers a deletion with nothing; the branch's name is handed back.
export const deleteBranchLive = implement(
  deleteBranch,
  ({ account, production, ...where }) =>
    Effect.gen(function* deleteBranchHandler() {
      yield* requirePersonApproval(deleteBranch);
      yield* note(where);
      const now = yield* readBranch({ account, at: branchOf(where), where });
      if (now.production !== production) {
        return yield* new NotAsApproved({
          branch: where.branch,
          production: now.production,
        });
      }
      yield* planetscale.send({
        account,
        method: "DELETE",
        ...branchOf(where),
      });
      return { branch: where.branch };
    })
);

export const describeCreateBranchLive = implementDescription(
  describeCreateBranch,
  newBranch.line
);
export const describeDeleteBranchLive = implementDescription(
  describeDeleteBranch,
  branchDeletion.line
);

export const listChangesLive = implement(
  listChanges,
  ({ account, page, per_page, ...where }) =>
    changePage({
      account,
      at: underBranch(where, "changes"),
      query: { page, per_page },
      where,
    }).pipe(
      Effect.map(({ items, next_page }) => ({ changes: items, next_page }))
    )
);

export const getChangeLive = implement(getChange, ({ account, id, ...where }) =>
  readChange({ account, at: underBranch(where, "changes", id), where })
);

export const listParametersLive = implement(
  listParameters,
  ({ account, internal, ...where }) =>
    readParameters({
      account,
      at: underBranch(where, "parameters"),
      query: { internal },
      where,
    }).pipe(Effect.map((parameters) => ({ parameters })))
);

export const listRolesLive = implement(
  listRoles,
  ({ account, page, per_page, q, ...where }) =>
    rolePage({
      account,
      at: underBranch(where, "roles"),
      query: { page, per_page, q },
      where,
    }).pipe(Effect.map(({ items, next_page }) => ({ next_page, roles: items })))
);

export const getRoleLive = implement(getRole, ({ account, id, ...where }) =>
  readRole({ account, at: underBranch(where, "roles", id), where })
);

export const listBackupsLive = implement(
  listBackups,
  ({ account, page, per_page, state, ...where }) =>
    backupPage({
      account,
      at: underBranch(where, "backups"),
      query: { page, per_page, state },
      where,
    }).pipe(
      Effect.map(({ items, next_page }) => ({ backups: items, next_page }))
    )
);

export const listDeployRequestsLive = implement(
  listDeployRequests,
  ({ account, organization, database, ...query }) =>
    deployRequestPage({
      account,
      at: deployRequests({ database, organization }),
      query,
      where: { database, organization },
    }).pipe(
      Effect.map(({ items, next_page }) => ({
        deploy_requests: items,
        next_page,
      }))
    )
);

export const getDeployRequestLive = implement(
  getDeployRequest,
  ({ account, number, ...where }) =>
    readDeployRequest({
      account,
      at: deployRequestOf(where, number),
      where,
    })
);

export const listClusterSizesLive = implement(
  listClusterSizes,
  ({ account, organization, ...query }) =>
    readClusterSizes({
      account,
      at: clusterSizes({ organization }),
      query,
      where: { organization },
    }).pipe(Effect.map((sizes) => ({ sizes })))
);
