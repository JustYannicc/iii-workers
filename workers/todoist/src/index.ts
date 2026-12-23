// The SDK copies every function's input and output into the engine's traces; Todoist's answers are
// a person's tasks, so payloads stay out of them.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { taskEvents } from "./events.ts";
import {
  createCommentLive,
  getProjectLive,
  listCommentsLive,
  listLabelsLive,
  listProjectsLive,
  listSectionsLive,
} from "./projects.ts";
import { todoist } from "./service.ts";
import { settings } from "./settings.ts";
import { sharedHandlers } from "./shared.ts";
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
  connections: manifest.connections,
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
  createCommentLive,
  ...sharedHandlers
);

runMain(
  Layer.mergeAll(functions, taskEvents.layer, todoist.registered).pipe(
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
