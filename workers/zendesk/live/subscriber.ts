// A subscriber that knows nothing of Zendesk but the event's id: it observes it with the plain SDK,
// prints each state its observer goes through and each event it receives, and observes once more for
// each line on stdin.
import { createInterface } from "node:readline";

import { registerWorker } from "iii-sdk";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to the engine to listen on.");
}
const iii = registerWorker(url, { workerName: "listener" });
const TARGET = "listener::ticket-changed";
iii.registerFunction(
  TARGET,
  // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
  async (delivery: { input?: unknown }) => {
    console.log(`EVENT ${JSON.stringify(delivery.input)}`);
    return null;
  },
  { description: "Prints each Zendesk event it receives." }
);
let tries = 0;
const listen = () => {
  tries += 1;
  const which = tries;
  iii
    .observe(
      { capture: ["input"], function_id: "zendesk::on-ticket-changed" },
      TARGET
    )
    .onStateChange((state, reason) => {
      console.log(
        `STATE ${which} ${state}${reason === undefined ? "" : ` ${reason.code} ${reason.message}`}`
      );
    });
};
listen();
createInterface({ input: process.stdin }).on("line", listen);
