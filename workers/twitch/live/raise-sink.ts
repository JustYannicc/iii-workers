// A sink for the live proof's raise that fails every time: registered on a scratch engine before
// the twitch worker, it holds twitch::on-live, and the engine routes the worker's raises of it here
// (to whichever registered the id first), where they never answer and the worker's call times out.
// Only for a scratch engine whose connect is the stand-in (stand-in.ts registers as `connect`).
import { once } from "node:events";

import { registerWorker } from "iii-sdk";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const iii = registerWorker(url, { workerName: "raise-sink" });

let held = 0;

iii.registerFunction(
  "twitch::on-live",
  async (input: { event_id?: string }) => {
    held += 1;
    console.log(`SINK held ${held}: ${input.event_id ?? "?"}`);
    // Never answers: the raise fails as a timeout, which may have landed.
    await once(new EventTarget(), "never");
    return null;
  },
  { description: "Stand-in that never answers a raise of twitch::on-live." }
);
console.log("SINK registered");
