import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { StatusUnavailable } from "./status-unavailable.ts";
import { StatusView } from "./view.ts";

export { StatusUnavailable } from "./status-unavailable.ts";

// Fixed text: it names neither the caller nor anything read.
export class StatusRefused extends Schema.TaggedError<StatusRefused>()(
  "StatusRefused",
  { message: Schema.Literal("watch::status answers the gateway only") }
) {}

// A worker name alone cannot prove identity. The view enforces disclosure.
export const status = defineFunction({
  callerBound: true,
  description:
    "Provider availability levels, resets, account counts and independent health incidents for the team dashboard.",
  error: Schema.Union([StatusUnavailable, StatusRefused]),
  id: "watch::status",
  input: Schema.Struct({}),
  internal: true,
  output: StatusView,
  readOnly: true,
});
