// What an app looks like to a person: its parts in plain words, and a diagram as data. The worker
// fills these in, the page draws them, and an automation written as code answers the same shapes.
// Nothing here knows the engine; a page may import it.
import * as Schema from "effect/Schema";

import { RunRow } from "./automations/page-contracts.ts";

/** What a node of a diagram stands for: what starts it, the app, a step, a choice, a call, who reacts, an end. */
export const NodeKindSchema = Schema.Literals([
  "trigger",
  "app",
  "step",
  "choice",
  "call",
  "reacts",
  "end",
]);
export type NodeKind = typeof NodeKindSchema.Type;

export const DiagramNodeSchema = Schema.Struct({
  id: Schema.String,
  kind: NodeKindSchema,
  title: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  app: Schema.optionalKey(
    Schema.String.annotate({
      description: "The app this node is about, as apps::get takes it.",
    })
  ),
});
export type DiagramNode = typeof DiagramNodeSchema.Type;

export const DiagramEdgeSchema = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  label: Schema.optionalKey(Schema.String),
});
export type DiagramEdge = typeof DiagramEdgeSchema.Type;

/** Nodes and the lines between them. An edge whose end is no node is left out when it is drawn. */
export const DiagramSchema = Schema.Struct({
  nodes: Schema.Array(DiagramNodeSchema),
  edges: Schema.Array(DiagramEdgeSchema),
});
export type Diagram = typeof DiagramSchema.Type;

/** A diagram with what it shows, such as the app as a whole or one of its automations. */
export const TitledDiagramSchema = Schema.Struct({
  title: Schema.String,
  diagram: DiagramSchema,
});
export type TitledDiagram = typeof TitledDiagramSchema.Type;

/** What a function does in the person's name, as its contract says (`onBehalf`). */
export const ActsSchema = Schema.Literals([
  "spends",
  "sends",
  "acts_physically",
  "deletes_for_good",
  "administers",
  "sends_to_person",
  "nobody_else",
]);
export type Acts = typeof ActsSchema.Type;

/** Something an app can do when it is asked. */
export const ToolSchema = Schema.Struct({
  function_id: Schema.String,
  title: Schema.String,
  description: Schema.String,
  only_reads: Schema.Boolean,
  acts: Schema.optionalKey(ActsSchema),
});
export type Tool = typeof ToolSchema.Type;

/** Another app, by the name apps::get takes and the title a person reads. */
export const AppRefSchema = Schema.Struct({
  app: Schema.String,
  title: Schema.String,
});
export type AppRef = typeof AppRefSchema.Type;

/** Something an app announces, and the apps that react to it. */
export const AnnouncedSchema = Schema.Struct({
  function_id: Schema.String,
  title: Schema.String,
  description: Schema.String,
  reacting: Schema.Array(AppRefSchema),
});
export type Announced = typeof AnnouncedSchema.Type;

const runs = {
  function_id: Schema.String.annotate({
    description: "The app's function that runs.",
  }),
  what: Schema.String.annotate({
    description: "What it then does, in words.",
  }),
};

export const ScheduleStartSchema = Schema.Struct({
  ...runs,
  when: Schema.String.annotate({
    description: "When it runs, in words, such as Every day at 06:30 (UTC).",
  }),
  next_at: Schema.optionalKey(
    Schema.Finite.annotate({
      description: "The next time, in epoch milliseconds.",
    })
  ),
  name: Schema.optionalKey(
    Schema.String.annotate({
      description: "The name a person gave a saved schedule.",
    })
  ),
  paused: Schema.optionalKey(Schema.Boolean),
});
export type ScheduleStart = typeof ScheduleStartSchema.Type;

export const WebStartSchema = Schema.Struct({
  ...runs,
  method: Schema.String,
  path: Schema.String,
});
export type WebStart = typeof WebStartSchema.Type;

export const EventStartSchema = Schema.Struct({
  ...runs,
  event: Schema.String,
  title: Schema.String,
  from: AppRefSchema,
  installed: Schema.Boolean.annotate({
    description: "Whether the app that announces it is on the engine.",
  }),
  paused: Schema.optionalKey(Schema.Boolean),
});
export type EventStart = typeof EventStartSchema.Type;

export const QueueStartSchema = Schema.Struct({
  ...runs,
  topic: Schema.String,
});
export type QueueStart = typeof QueueStartSchema.Type;

/** Everything that makes an app act by itself. */
export const StartsSchema = Schema.Struct({
  schedules: Schema.Array(ScheduleStartSchema),
  web_addresses: Schema.Array(WebStartSchema),
  events: Schema.Array(EventStartSchema),
  queues: Schema.Array(QueueStartSchema),
});
export type Starts = typeof StartsSchema.Type;

/** One step of an automation: work, a question for the person, a wait until a time, or an end. */
export const StageSchema = Schema.Struct({
  name: Schema.String,
  title: Schema.String,
  kind: Schema.Literals(["work", "ask", "wait", "end"]),
  moves: Schema.Array(
    Schema.Struct({
      to: Schema.String,
      when: Schema.optionalKey(Schema.String),
    })
  ),
  calls: Schema.Array(
    Schema.Struct({
      function_id: Schema.String,
      title: Schema.String,
      from: AppRefSchema,
    })
  ),
});
export type Stage = typeof StageSchema.Type;

/** An automation's steps, in the order they are declared. */
export const AutomationSchema = Schema.Struct({
  id: Schema.String,
  description: Schema.String,
  start: Schema.String,
  stages: Schema.Array(StageSchema),
});
export type Automation = typeof AutomationSchema.Type;

const identity = {
  app: Schema.String.annotate({
    description: "The app's name on the engine; what apps::get takes.",
  }),
  title: Schema.String,
  description: Schema.String.annotate({
    description: "One sentence of what it does; empty when nothing says.",
  }),
  kind: Schema.Literals(["app", "automation"]),
  part_of_iii: Schema.Boolean.annotate({
    description: "Whether it belongs to iii itself.",
  }),
  connected_since: Schema.optionalKey(
    Schema.Finite.annotate({ description: "Epoch milliseconds." })
  ),
  on: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Whether a saved automation starts by itself; absent for an app.",
    })
  ),
  lastRun: Schema.optionalKey(
    RunRow.annotate({
      description:
        "A saved automation's latest run and what came of it; absent for an app, and when it never ran.",
    })
  ),
};

/** An app in the list: who it is, and how much of each part it has. */
export const AppSummarySchema = Schema.Struct({
  ...identity,
  counts: Schema.Struct({
    tools: Schema.Int,
    events: Schema.Int,
    schedules: Schema.Int,
    web_addresses: Schema.Int,
    reactions: Schema.Int,
  }),
});
export type AppSummary = typeof AppSummarySchema.Type;

/** Everything about one app. A part it has nothing of is an empty list or absent. */
export const AppSchema = Schema.Struct({
  ...identity,
  tools: Schema.Array(ToolSchema),
  events: Schema.Array(AnnouncedSchema),
  starts: StartsSchema,
  automations: Schema.Array(AutomationSchema),
  settings_id: Schema.optionalKey(
    Schema.String.annotate({
      description: "The id of its settings in iii, when it has any.",
    })
  ),
  instructions: Schema.optionalKey(
    Schema.String.annotate({
      description: "Its instructions for agents, as Markdown.",
    })
  ),
  diagrams: Schema.Array(TitledDiagramSchema),
});
export type App = typeof AppSchema.Type;

/** An app as the list shows it. */
export const summaryOf = (app: Omit<App, "diagrams">): AppSummary => {
  const summary: AppSummary = {
    app: app.app,
    counts: {
      events: app.events.length,
      reactions: app.starts.events.length,
      schedules: app.starts.schedules.length,
      tools: app.tools.length,
      web_addresses: app.starts.web_addresses.length,
    },
    description: app.description,
    kind: app.kind,
    part_of_iii: app.part_of_iii,
    title: app.title,
  };
  const { connected_since, lastRun, on } = app;
  const said = on === undefined ? summary : { ...summary, on };
  const ran = lastRun === undefined ? said : { ...said, lastRun };
  return connected_since === undefined ? ran : { ...ran, connected_since };
};
