// A flow's declaration as data: what `<id>::get` carries on its metadata (`flow`), so anything
// that lists the engine's functions knows which worker serves a flow and can draw it, without
// calling it. No Node here: a page may import it.
import * as Schema from "effect/Schema";

export const FlowStageSchema = Schema.Struct({
  name: Schema.String,
  /** Absent for an end, which has only its name. */
  label: Schema.optionalKey(Schema.String),
  kind: Schema.Literals(["work", "ask", "wait", "end"]),
  /** Where a record may go next. For a wait, `next[0]` is where it goes at its time. */
  next: Schema.Array(Schema.String),
  /** Where a record goes after the last failed try. */
  on_fail: Schema.optionalKey(Schema.String),
  /** The functions the stage says it calls. */
  calls: Schema.Array(Schema.String),
});
export type FlowStage = typeof FlowStageSchema.Type;

export const FlowPictureSchema = Schema.Struct({
  id: Schema.String,
  description: Schema.String,
  start: Schema.String,
  stages: Schema.Array(FlowStageSchema),
});
export type FlowPicture = typeof FlowPictureSchema.Type;
