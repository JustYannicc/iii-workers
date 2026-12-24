import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { ClaudeWeeksView } from "./claude-weeks.ts";
import { EmptyDashboardInput } from "./dashboard-input.ts";

export class ClaudeWeeksFailure extends Schema.TaggedError<ClaudeWeeksFailure>()(
  "ClaudeWeeksFailure",
  { reason: Schema.Literals(["refused", "unavailable"]) }
) {}

export const claudeWeeks = defineFunction({
  callerBound: true,
  id: "watch::claude-weeks",
  description:
    "Read grouped Claude weekly limits and resets for the administrator dashboard.",
  input: EmptyDashboardInput,
  output: ClaudeWeeksView,
  error: ClaudeWeeksFailure,
  internal: true,
  observable: false,
  readOnly: true,
});
