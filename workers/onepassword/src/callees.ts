// The functions of iii-workers' notify that this worker calls. Their contracts are written down here:
// a dependency on notify would close a circle, since it stands on messages and connect, and connect
// on this worker.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

/** Tells the person something, and reaches nobody but them. `details` never go to a device. */
export const notifyPerson = defineFunction({
  description: "Tells the person something.",
  id: "notify::send",
  input: Schema.Struct({
    body: Schema.String,
    deliveryId: Schema.String,
    details: Schema.String,
    title: Schema.String,
    urgency: Schema.optionalKey(Schema.Literals(["normal", "urgent"])),
  }),
  onBehalf: "sends_to_person",
  output: Schema.Unknown,
});

/** Takes back a notice of this worker's own. */
export const withdrawNotice = defineFunction({
  description: "Takes back one of the calling worker's own notices.",
  id: "notify::withdraw",
  input: Schema.Struct({ deliveryId: Schema.String }),
  onBehalf: "nobody_else",
  output: Schema.Unknown,
});
