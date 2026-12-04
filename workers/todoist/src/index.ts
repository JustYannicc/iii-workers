import { Effect, Layer, Schedule } from "effect";
import { call, layer, runMain, serve } from "iii-effect";
import { registerService } from "signalbox-connect/contracts";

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

// Tell connect how Todoist signs people in. Connect keeps it, so once is enough; it is repeated
// until connect answers because either worker may start first.
const registered = Layer.effectDiscard(
  call(registerService, todoist).pipe(
    Effect.tapError((failure) =>
      Effect.logWarning(`connect is not answering yet: ${failure.message}`)
    ),
    Effect.retry(Schedule.spaced("5 seconds")),
    Effect.forkScoped
  )
);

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

runMain(Layer.mergeAll(functions, registered).pipe(Layer.provide(worker)));
