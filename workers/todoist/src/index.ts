// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  createCommentLive,
  getProjectLive,
  listCommentsLive,
  listLabelsLive,
  listProjectsLive,
  listSectionsLive,
} from "./projects.ts";
import { todoist } from "./service.ts";
import {
  closeTaskLive,
  createTaskLive,
  deleteTaskLive,
  getTaskLive,
  listCompletedTasksLive,
  listTasksLive,
  reopenTaskLive,
  updateTaskLive,
} from "./tasks.ts";

const worker = layer({
  description:
    "Todoist's tasks, projects, sections, labels and comments as functions.",
  name: manifest.name,
  version: manifest.version,
});

const functions = serve(
  listTasksLive,
  getTaskLive,
  listCompletedTasksLive,
  createTaskLive,
  updateTaskLive,
  closeTaskLive,
  reopenTaskLive,
  deleteTaskLive,
  listProjectsLive,
  getProjectLive,
  listSectionsLive,
  listLabelsLive,
  listCommentsLive,
  createCommentLive
);

runMain(
  Layer.mergeAll(functions, todoist.registered).pipe(Layer.provide(worker))
);
