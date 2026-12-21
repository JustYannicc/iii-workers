import * as Schema from "effect/Schema";

export class UsageUnavailable extends Schema.TaggedError<UsageUnavailable>()(
  "UsageUnavailable",
  { reason: Schema.Literal("unavailable") }
) {
  override get message() {
    return `The usage report is ${this.reason}`;
  }
}
