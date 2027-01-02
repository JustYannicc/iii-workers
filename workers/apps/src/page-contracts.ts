// The contracts the worker's page uses, and nothing of another worker's: src/contracts.ts has them
// all, these among them.
import * as Schema from "effect/Schema";
import { CallFailed, defineFunction } from "iii-effect/contract";

import {
  AppSchema,
  AppSummarySchema,
  LeavingAppSchema,
  TitledDiagramSchema,
} from "./shapes.ts";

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
  callerBound: {
    no: "Only the page is shown what was written into the person's automations; everyone else gets the same list, with their names alone.",
  },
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
  callerBound: {
    no: "Only the page is shown what was written into an automation; everyone else gets the same answer without it.",
  },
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

/**
 * For the page alone: it holds the names of the person's accounts and exit nodes, and which site
 * leaves where, which web-sessions tells no agent.
 */
export const map = defineFunction({
  callers: "app",
  description:
    "By which route and exit node each app's traffic is set to leave, and for which accounts: a diagram per route, and the apps that take none. What is set, never where traffic went.",
  id: "apps::map",
  input: Schema.Struct({}),
  internal: true,
  // An observer would receive the names too.
  observable: false,
  output: Schema.Struct({
    direct: Schema.Array(LeavingAppSchema).annotate({
      description:
        "The apps no route is set for in web-sessions. One with a proxy of its own is among them.",
    }),
    nowhere: Schema.Array(LeavingAppSchema).annotate({
      description:
        "The apps set to a browser that is not available, so that every call is refused.",
    }),
    routes: Schema.Array(TitledDiagramSchema).annotate({
      description:
        "Each route by its name, also one nothing takes: accounts, apps, the route, its exit nodes.",
    }),
    unknown: Schema.Array(LeavingAppSchema).annotate({
      description:
        "The apps of which nobody said whether a route is set: a website's, or one whose worker is away.",
    }),
    unread: Schema.Array(
      Schema.Literals(["accounts", "routes", "sites"])
    ).annotate({
      description:
        "What is missing from the map since its worker did not answer: the accounts, the state of the routes, or which site takes which.",
    }),
  }),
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
