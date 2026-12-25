// A subscriber that knows nothing of GitLab but the events' ids: it observes them with the plain SDK
// and prints each event it receives as one JSON line.
import { registerWorker } from "iii-sdk";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to the engine to listen on.");
}
const iii = registerWorker(url, { workerName: "listener" });
for (const event of [
  "on-merge-request-changed",
  "on-issue-changed",
  "on-pipeline-finished",
]) {
  const target = `listener::${event.slice(3)}`;
  iii.registerFunction(
    target,
    // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
    async (delivery: { input?: unknown }) => {
      console.log(`EVENT ${JSON.stringify({ event, input: delivery.input })}`);
      return null;
    },
    { description: "Prints each GitLab event it receives." }
  );
  iii.observe({ capture: ["input"], function_id: `gitlab::${event}` }, target);
}
