// A subscriber that knows nothing of Confluence but the events' ids: it observes them with the plain
// SDK and prints each event it receives as one JSON line.
import { registerWorker } from "iii-sdk";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to the engine to listen on.");
}
const TARGET = "listener::content-changed";
const iii = registerWorker(url, { workerName: "listener" });
iii.registerFunction(
  TARGET,
  // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
  async (delivery: { input?: unknown }) => {
    console.log(`EVENT ${JSON.stringify(delivery.input)}`);
    return null;
  },
  { description: "Prints each Confluence event it receives." }
);
for (const function_id of [
  "confluence::on-page-changed",
  "confluence::on-blogpost-changed",
]) {
  iii.observe({ capture: ["input"], function_id }, TARGET);
}
