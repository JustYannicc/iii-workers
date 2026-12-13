// A sink for the live proof's raise that fails every time: it registers youtube::on-upload under
// another worker's name (raise-sink) with a handler that never answers. Started before the youtube
// worker, it registered the id first, and iii 0.27.1 sends remote calls of an id to the worker
// that registered it first: so the worker's own raises reach it and fail as TIMEOUT, a raise that
// may have landed. Only for a scratch engine.
import { setTimeout as sleep } from "node:timers/promises";

import { registerWorker } from "iii-sdk";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const iii = registerWorker(url, { workerName: "raise-sink" });

// The longest a timer waits, about 24 days: far past any caller's timeout, so every call it takes
// times out at its caller.
const LONGEST_MS = 2_147_483_647;

iii.registerFunction(
  "youtube::on-upload",
  async (input: { event_id?: string }) => {
    console.log(`SWALLOWED ${input.event_id ?? "?"}`);
    return await sleep(LONGEST_MS, null);
  },
  { description: "Raise sink: takes the event and never answers." }
);
console.log("READY");
