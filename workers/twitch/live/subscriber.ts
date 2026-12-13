// A subscriber that knows nothing of Twitch but the events' ids: it observes twitch::on-live and
// twitch::on-past-broadcast with the plain SDK and prints each event it receives as one JSON line,
// with the event it came from.
import { registerWorker } from "iii-sdk";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to the engine to listen on.");
}
const iii = registerWorker(url, { workerName: "listener" });

const EVENTS = ["twitch::on-live", "twitch::on-past-broadcast"] as const;

for (const event of EVENTS) {
  const target = `listener::got-${event.slice("twitch::on-".length)}`;
  iii.registerFunction(
    target,
    // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
    async (delivery: { input?: unknown }) => {
      console.log(`EVENT ${JSON.stringify({ event, input: delivery.input })}`);
      return null;
    },
    { description: `Prints each ${event} it receives.` }
  );
}

const observers = EVENTS.map((event) =>
  iii.observe(
    { capture: ["input"], function_id: event },
    `listener::got-${event.slice("twitch::on-".length)}`
  )
);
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
