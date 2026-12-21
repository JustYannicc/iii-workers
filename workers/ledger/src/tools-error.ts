import * as Schema from "effect/Schema";

export class ToolsUnavailable extends Schema.TaggedError<ToolsUnavailable>()(
  "ToolsUnavailable",
  {}
) {
  override readonly message = "Weekly tool report unavailable";
}
