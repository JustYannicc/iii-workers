// A subscriber that knows nothing of YouTube but the events' ids: it observes youtube::on-upload
// and youtube::on-live with the plain SDK and prints each event it receives as one JSON line,
// with the event it came on.
import { registerWorker } from "iii-sdk";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to the engine to listen on.");
}
const iii = registerWorker(url, { workerName: "listener" });

const EVENTS = ["youtube::on-upload", "youtube::on-live"] as const;

const observers = EVENTS.map((event) => {
  const target = `listener::got-${event.replace("youtube::", "")}`;
  iii.registerFunction(
    target,
    // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
    async (delivery: { input?: unknown }) => {
      console.log(`EVENT ${JSON.stringify({ event, input: delivery.input })}`);
      return null;
    },
    { description: `Prints each ${event} it receives.` }
  );
  return iii.observe({ capture: ["input"], function_id: event }, target);
});
try {
  await Promise.all(
    observers.map(async (observer) => {
      await observer.ready();
    })
  );
  console.log("OBSERVING");
} catch (error) {
  console.log(`OBSERVE FAILED ${String(error)}`);
}
