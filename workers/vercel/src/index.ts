// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  deploymentEventsLive,
  getDeploymentLive,
  getProjectLive,
  getUserLive,
  listDeploymentsLive,
  listEnvLive,
  listProjectsLive,
  listTeamsLive,
} from "./functions.ts";
import { vercel } from "./service.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Vercel projects, deployments and their build logs as functions, for any Vercel account connected through connect.",
  name: manifest.name,
  version: manifest.version,
});

const functions = serve(
  getUserLive,
  listTeamsLive,
  listProjectsLive,
  getProjectLive,
  listDeploymentsLive,
  getDeploymentLive,
  deploymentEventsLive,
  listEnvLive
);

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(functions, vercel.registered).pipe(Layer.provide(worker))
);
