// A diagram as data: its nodes and the lines between them. Apart from shapes.ts, since an automation's
// contracts answer one too and shapes.ts is made of those.
import * as Schema from "effect/Schema";

/**
 * What a node of a diagram stands for: what starts it, the app, a step, a choice, a call, who reacts,
 * an end; on the map an account, a route its traffic takes, and where it leaves.
 */
const NodeKindSchema = Schema.Literals([
  "trigger",
  "app",
  "step",
  "choice",
  "call",
  "reacts",
  "end",
  "account",
  "route",
  "exit",
]);
export type NodeKind = typeof NodeKindSchema.Type;

const DiagramNodeSchema = Schema.Struct({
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

const DiagramEdgeSchema = Schema.Struct({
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
