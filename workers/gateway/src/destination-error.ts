import * as Schema from "effect/Schema";

const DestinationField = Schema.Literals([
  "url",
  "managementKey",
  "history.url",
  "history.adminKey",
  "trafficUrl",
]);

export class DestinationNotAllowed extends Schema.TaggedError<DestinationNotAllowed>()(
  "DestinationNotAllowed",
  { instance: Schema.String, field: DestinationField }
) {
  override get message() {
    return `The gateway's GATEWAY_INSTANCES does not allow ${this.field} for ${this.instance}.`;
  }
}
