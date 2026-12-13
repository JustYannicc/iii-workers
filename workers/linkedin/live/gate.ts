// approval-gate with receipts standing in, for the proof on a scratch engine: a process named
// `approval-gate` that serves `approval::receipt::consume` from person-approval's GateStandIn, so
// requirePersonApproval spends a receipt as it would at a gate that keeps them. Stock
// approval-gate keeps none yet. Nothing is allowed until the proof that started it says a person
// allowed exactly one call: it sends `{ allow, fn, session }` over the IPC channel, with the
// arguments as the harness will send them, and gets back how many receipts are held.
//
//   started by live/prove.ts (child_process.fork), with III_URL set
import { Layer, Schema } from "effect";
import { layer, runMain, serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";

import { removeExperience, setHeadline } from "../src/contracts.ts";

const gate = new GateStandIn();

const Allow = Schema.Struct({
  allow: Schema.Unknown,
  fn: Schema.Literals([setHeadline.id, removeExperience.id]),
  session: Schema.NonEmptyString,
});

process.on("message", (message) => {
  const { allow, fn, session } = Schema.decodeUnknownSync(Allow)(message);
  if (fn === setHeadline.id) {
    gate.allow(
      setHeadline,
      Schema.decodeUnknownSync(setHeadline.json.input)(allow),
      session
    );
  } else {
    gate.allow(
      removeExperience,
      Schema.decodeUnknownSync(removeExperience.json.input)(allow),
      session
    );
  }
  process.send?.({ asked: gate.asked.length, receipts: gate.size });
});

runMain(
  serve(gate.consume).pipe(
    Layer.provide(
      layer({
        description:
          "Stands in for approval-gate with receipts in the linkedin proof.",
        name: "approval-gate",
        version: "0.0.1",
      })
    )
  )
);
