// What the worker offers: ids, typed input and output, typed failures. The engine shows the
// JSON Schemas derived from these, and the page imports this file.
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";

import { AppSchema, AppSummarySchema } from "./shapes.ts";

export {
  ChangedMeanwhile,
  describeSave,
  getAutomation,
  listAutomations,
  NoAnswer,
  NoSuchAutomation,
  NotSaved,
  NotStarted,
  onTrigger,
  runAutomation,
  saveAutomation,
  switchAutomation,
  think,
} from "./automations/contracts.ts";
export { onRouterReady, stream } from "./automations/provider-contracts.ts";

export class AppNotFound extends Schema.TaggedError<AppNotFound>()(
  "AppNotFound",
  { app: Schema.String }
) {
  override get message() {
    return `No app called ${JSON.stringify(this.app)} is on this engine; apps::list has their names`;
  }
}

export const list = defineFunction({
  description:
    "Every app on the engine, automations included: what each does in one sentence, whether it is part of iii, and how many tools, events, schedules, web addresses and reactions it has.",
  // The engine's own lists could not be read.
  error: CallFailed,
  id: "apps::list",
  input: Schema.Struct({}),
  output: Schema.Struct({ apps: Schema.Array(AppSummarySchema) }),
  readOnly: true,
});

export const get = defineFunction({
  description:
    "Everything about one app: what it can do, what starts it (schedules, web addresses, other apps' events, queues), what it announces and who reacts, an automation's steps, its instructions for agents, and diagrams of it as nodes and edges.",
  error: Schema.Union([AppNotFound, CallFailed]),
  id: "apps::get",
  input: Schema.Struct({
    app: Schema.String.annotate({
      description: "The app's name, as apps::list gives it.",
    }),
  }),
  output: AppSchema,
  readOnly: true,
});

/** `apps::on-changed`: an app came, went or changed. It says only that: read the apps again. */
export const changed = defineFunction({
  description:
    "Called by apps when an app came, went, or changed what it offers or reacts to. Observe it, then read apps::list again; only apps calls it.",
  id: "apps::on-changed",
  input: Schema.Struct({
    apps: Schema.Int.annotate({ description: "How many apps there are now." }),
  }),
  output: Schema.Struct({ apps: Schema.Int }),
  private: true,
});

/**
 * The target of the engine's own change events. It reads nothing of what it is handed: it only
 * says something may have changed, and the worker looks for itself (changes.ts).
 */
export const engineChanged = defineFunction({
  description:
    "Told by the engine that its workers, functions or observers changed; apps then looks what changed. Not for agents.",
  id: "apps::on-engine-changed",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({}),
  readOnly: true,
});
