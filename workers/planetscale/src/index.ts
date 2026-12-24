// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  createBranchLive,
  deleteBranchLive,
  describeCreateBranchLive,
  describeDeleteBranchLive,
  getBranchLive,
  getChangeLive,
  getDatabaseLive,
  getDeployRequestLive,
  getRoleLive,
  listBackupsLive,
  listBranchesLive,
  listChangesLive,
  listClusterSizesLive,
  listDatabasesLive,
  listDeployRequestsLive,
  listOrganizationsLive,
  listParametersLive,
  listRolesLive,
} from "./inventory.ts";
import {
  getInstantMetricsLive,
  getMetricsLive,
  getQueryMetricsLive,
  listQueriesLive,
  listQueryErrorsLive,
} from "./performance.ts";
import { planetscale } from "./service.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "PlanetScale's organizations, databases, branches, metrics and Query Insights as functions, for any PlanetScale account connected through connect.",
  name: manifest.name,
  version: manifest.version,
});

const functions = serve(
  listOrganizationsLive,
  listDatabasesLive,
  getDatabaseLive,
  listBranchesLive,
  getBranchLive,
  createBranchLive,
  deleteBranchLive,
  describeCreateBranchLive,
  describeDeleteBranchLive,
  getMetricsLive,
  getInstantMetricsLive,
  getQueryMetricsLive,
  listQueriesLive,
  listQueryErrorsLive,
  listChangesLive,
  getChangeLive,
  listParametersLive,
  listRolesLive,
  getRoleLive,
  listBackupsLive,
  listDeployRequestsLive,
  getDeployRequestLive,
  listClusterSizesLive
);

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(functions, planetscale.registered).pipe(Layer.provide(worker))
);
