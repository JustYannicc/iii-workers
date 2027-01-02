import { Schema } from "effect";

export class ServerNotHeld extends Schema.TaggedError<ServerNotHeld>()(
  "ServerNotHeld",
  {
    code: Schema.Literals([
      "not_connect",
      "name_invalid",
      "named_already",
      "gate_unavailable",
    ]),
    reason: Schema.String,
  }
) {
  override get message() {
    return this.reason;
  }
}
