// A subscriber that knows nothing of Vercel but the event's id: it observes it with the plain SDK
// and prints each event it receives as one JSON line.
import { registerWorker } from "iii-sdk";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to the engine to listen on.");
}
const iii = registerWorker(url, { workerName: "listener" });
const TARGET = "listener::deployment-changed";
iii.registerFunction(
  TARGET,
  // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
  async (delivery: { input?: unknown }) => {
    console.log(`EVENT ${JSON.stringify(delivery.input)}`);
    return null;
  },
  { description: "Prints each Vercel event it receives." }
);
iii.observe(
  { capture: ["input"], function_id: "vercel::on-deployment-changed" },
  TARGET
);
