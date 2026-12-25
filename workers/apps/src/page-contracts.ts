// The contracts the worker's page uses, and nothing of another worker's: src/contracts.ts has them
// all, these among them.
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";

import { AppSchema, AppSummarySchema } from "./shapes.ts";

export {
  ChangedMeanwhile,
  getAutomation,
  listAutomations,
  NoSuchAutomation,
  NotAllowedHere,
  NotStarted,
  runAutomation,
  switchAutomation,
} from "./automations/page-contracts.ts";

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
  output: Schema.Struct({
    apps: Schema.Array(AppSummarySchema),
    automations_unread: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "There only when the automations saved here could not be read: they are missing from the list, however many there are.",
      })
    ),
  }),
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

/** `apps::on-changed`: an app came, went or changed, or an automation ran. It says only that: read the apps again. */
export const changed = defineFunction({
  description:
    "Called by apps when an app came, went, or changed what it offers or reacts to, and when an automation ran. Observe it, then read apps::list again; only apps calls it.",
  id: "apps::on-changed",
  input: Schema.Struct({
    apps: Schema.Int.annotate({ description: "How many apps there are now." }),
  }),
  output: Schema.Struct({ apps: Schema.Int }),
  private: true,
});
