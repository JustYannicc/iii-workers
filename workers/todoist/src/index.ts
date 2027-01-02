// The SDK copies every function's input and output into the engine's traces; Todoist's answers are
// a person's tasks, so payloads stay out of them.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { commentChangesLive } from "./comment-changes.ts";
import { taskEvents, forgetting } from "./events.ts";
import { filtersLive } from "./filters.ts";
import { labelChangesLive } from "./label-changes.ts";
import { moves } from "./move.ts";
import { projectChangesLive } from "./project-changes.ts";
import {
  createCommentLive,
  getProjectLive,
  listCommentsLive,
  listLabelsLive,
  listProjectsLive,
  listSectionsLive,
} from "./projects.ts";
import { remindersLive } from "./reminders.ts";
import { sectionChangesLive } from "./section-changes.ts";
import { todoist } from "./service.ts";
import { settings } from "./settings.ts";
import { sharedHandlers } from "./shared.ts";
import { taskChangesLive } from "./task-changes.ts";
import { taskWatching } from "./task-watch.ts";
import {
  closeTaskLive,
  createTaskLive,
  getTaskLive,
  listCompletedTasksLive,
  listTasksLive,
  reopenTaskLive,
  updateTaskLive,
} from "./tasks.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Todoist's tasks, projects, sections, labels, comments, reminders and filters as functions.",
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
  listProjectsLive,
  getProjectLive,
  listSectionsLive,
  listLabelsLive,
  listCommentsLive,
  createCommentLive,
  ...taskChangesLive,
  ...moves,
  ...projectChangesLive,
  ...sectionChangesLive,
  ...labelChangesLive,
  ...commentChangesLive,
  ...remindersLive,
  ...filtersLive,
  ...sharedHandlers
);

runMain(
  Layer.mergeAll(
    functions,
    taskEvents.layer,
    forgetting,
    taskWatching.layer,
    todoist.registered
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
