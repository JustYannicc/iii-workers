/* oxlint-disable max-classes-per-file -- the layer's own failures, one line each, imported from one place. */
// The layer's own failures, beside those a service sends (shapes.ts).
import { Schema } from "effect";

import { ServiceId } from "./shapes.ts";

/** No worker on the engine serves this operation for this service. */
export class NoProvider extends Schema.TaggedError<NoProvider>()("NoProvider", {
  function_id: Schema.String,
  service: ServiceId,
}) {
  override get message() {
    return `No worker on this engine serves ${this.function_id}: start the ${this.service} worker, or see watching::services::list for the services there are.`;
  }
}

/** No play is kept under this id, or it was forgotten. */
export class NoSuchPlay extends Schema.TaggedError<NoSuchPlay>()("NoSuchPlay", {
  id: Schema.String,
}) {
  override get message() {
    return `No play is kept under ${this.id}.`;
  }
}

/** The play is not the one the person approving read about. Nothing was changed. */
export class NotThatPlay extends Schema.TaggedError<NotThatPlay>()(
  "NotThatPlay",
  { id: Schema.String }
) {
  override get message() {
    return `The play ${this.id} has another title or start than the person read: nothing was changed. Read it again with watching::history::get.`;
  }
}

/** The history's database could not be reached or refused the statement. */
export class HistoryUnavailable extends Schema.TaggedError<HistoryUnavailable>()(
  "HistoryUnavailable",
  { reason: Schema.String }
) {
  override get message() {
    return `The watch history could not be read or written: ${this.reason}`;
  }
}
