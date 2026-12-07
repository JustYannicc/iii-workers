import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  createCommentLive,
  getProjectLive,
  listCommentsLive,
  listProjectsLive,
} from "./projects.ts";
import { todoist } from "./service.ts";
import {
  closeTaskLive,
  createTaskLive,
  deleteTaskLive,
  getTaskLive,
  listTasksLive,
  reopenTaskLive,
  updateTaskLive,
} from "./tasks.ts";

const worker = layer({
  description: "Todoist's tasks, projects and comments as functions.",
  name: manifest.name,
  version: manifest.version,
});

const functions = serve(
  listTasksLive,
  getTaskLive,
  createTaskLive,
  updateTaskLive,
  closeTaskLive,
  reopenTaskLive,
  deleteTaskLive,
  listProjectsLive,
  getProjectLive,
  listCommentsLive,
  createCommentLive
);

runMain(
  Layer.mergeAll(functions, todoist.registered).pipe(Layer.provide(worker))
);
