// A person's threads pass through this worker: the SDK must not copy any function's input or
// output into the engine's traces.
import "iii-effect/private";
import { Effect, Layer } from "effect";
import { layer, observe, runMain, serve } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import manifest from "../package.json" with { type: "json" };
import {
  answerLive,
  cancelLive,
  chatDeletedLive,
  describeLive,
  modelsLive,
  steerLive,
  turnEndedLive,
  turnLive,
} from "./chat/agent.ts";
import { chatsLayer } from "./chat/chats.ts";
import { chatDeleted, turnEnded } from "./chat/contracts.ts";
import { openDoor } from "./door/listener.ts";
import { originLive } from "./door/origin.ts";
import { settings } from "./settings.ts";
import { socketAddress } from "./t3/address.ts";
import { t3Layer } from "./t3/t3.ts";
import {
  describeStartLive,
  projectsLive,
  startLive,
  statusLive,
  threadsLive,
} from "./threads.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Shows T3 Code's threads in iii's console, where they can be continued, stopped and answered, and starts new ones from iii.",
  name: manifest.name,
  version: manifest.version,
});

// Read again for every connection, so a new token counts without a restart.
const t3 = t3Layer({
  address: socketAddress(process.env.T3_CODE_URL),
  token: settings.get.pipe(Effect.flatMap(({ token }) => resolveSecret(token))),
});

// A chat a person deletes stays deleted, though its thread goes on in T3 Code.
const deletions = Layer.effectDiscard(
  observe({ function_id: "session::on-deleted" }, chatDeleted, {
    id: "t3-code-chat-deleted",
  })
);

// A turn the harness ended by itself gets another one while its run goes on.
const endings = Layer.effectDiscard(
  observe({ function_id: "harness::on-turn-completed" }, turnEnded, {
    id: "t3-code-turn-ended",
  })
);

// Closed unless the machine names a socket for it.
const doorSocket = process.env.T3_CODE_DOOR ?? "";
const door =
  doorSocket === ""
    ? Layer.empty
    : Layer.effectDiscard(openDoor(doorSocket).pipe(Effect.forkScoped));

runMain(
  Layer.mergeAll(
    serve(
      statusLive,
      projectsLive,
      threadsLive,
      startLive,
      describeStartLive,
      describeLive,
      modelsLive,
      turnLive,
      steerLive,
      cancelLive,
      answerLive,
      chatDeletedLive,
      turnEndedLive,
      originLive
    ),
    endings,
    deletions,
    door
  ).pipe(
    Layer.provide(chatsLayer),
    Layer.provide(t3),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
