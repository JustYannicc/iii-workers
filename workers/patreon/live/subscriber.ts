// A subscriber that knows nothing of Patreon but the event's id: it observes
// patreon::on-membership with the plain SDK and prints each event it receives as one JSON line.
import { registerWorker } from "iii-sdk";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to the engine to listen on.");
}
const iii = registerWorker(url, { workerName: "membership-listener" });

iii.registerFunction(
  "membership-listener::got",
  // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
  async (delivery: { input?: unknown }) => {
    console.log(`EVENT ${JSON.stringify(delivery.input)}`);
    return null;
  },
  { description: "Prints each membership event it receives." }
);

const observer = iii.observe(
  { capture: ["input"], function_id: "patreon::on-membership" },
  "membership-listener::got"
);
try {
  await observer.ready();
  console.log("OBSERVING");
} catch (error) {
  console.log(`OBSERVE FAILED ${String(error)}`);
}
