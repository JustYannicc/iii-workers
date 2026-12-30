import "iii-effect/private";
import { Effect, Layer, Option, Schedule } from "effect";
import { consolePage, layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { configuredAccess } from "./access.ts";
import { configuredChatNotice } from "./chat-notice.ts";
import { decisionListener } from "./decide/listener.ts";
import { OpenPage, pagePlace } from "./decide/place.ts";
import { inbox } from "./functions.ts";
import { configuredOpens } from "./opens.ts";
import { runPasskeyCommand } from "./passkey-command.ts";
import { settings } from "./settings.ts";
import { checkNamespace } from "./store.ts";

const worker = layer({
  connections: manifest.connections,
  description: "Questions for a person and what waits across agent sessions.",
  name: manifest.name,
  version: manifest.version,
});
const page = consolePage(new URL("../ui/dist/", import.meta.url), {
  modules: ["page-body.js"],
});
// The page where held calls are decided is off until the environment says whom it answers.
const decisions = Layer.unwrap(
  pagePlace(process.env).pipe(
    Effect.map((place) =>
      (place === undefined
        ? inbox
        : Layer.merge(inbox, Layer.effectDiscard(decisionListener(place)))
      ).pipe(
        Layer.provide(Layer.succeed(OpenPage, Option.fromNullishOr(place)))
      )
    )
  )
);
const installed = Layer.unwrap(
  checkNamespace.pipe(
    Effect.retry({
      times: 4,
      while: (error) => error.reason === "unavailable",
      schedule: Schedule.spaced("1 second"),
    }),
    Effect.as(Layer.mergeAll(decisions, page))
  )
);
if (process.argv[2] === "passkey") {
  // For whoever runs this worker, on its own machine. It joins no engine.
  await Effect.runPromise(runPasskeyCommand(process.argv.slice(3)));
} else {
  runMain(
    installed.pipe(
      Layer.provide(configuredAccess),
      Layer.provide(configuredChatNotice),
      Layer.provide(configuredOpens),
      Layer.provide(settings.layer),
      Layer.provide(worker)
    )
  );
}
