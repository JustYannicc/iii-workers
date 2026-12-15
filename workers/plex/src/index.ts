// What a person watches is theirs: payloads stay out of the engine's traces.
import "iii-effect/private";
import { Effect, Layer } from "effect";
import { layer, observe, runMain, serve } from "iii-effect";
import { HttpRequest, routeObserverId } from "iii-effect-adapters/http-api";

import manifest from "../package.json" with { type: "json" };
import { WEBHOOK_PATH, webhook } from "./contracts.ts";
import { makeFollower, onPlayLive } from "./follow.ts";
import { functionsLive } from "./functions.ts";
import { libraryLive } from "./library.ts";
import { playbackLive } from "./playback.ts";
import { makePolling } from "./poll.ts";
import { community, discover, metadata, plexTv } from "./service.ts";
import { settings } from "./settings.ts";
import { watchingLive } from "./watching.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "A person's own Plex Media Server and Plex account, with On Deck, the watchlist, history, progress and plays as they happen.",
  name: manifest.name,
  version: manifest.version,
});

const { checkLive, webhookLive } = makeFollower();
const { accountChangedLive, polling } = makePolling();

// POST /plex/webhook on iii's http worker reaches plex::webhook, under a stable observer id.
const route = Layer.effectDiscard(
  observe(
    {
      args: { method: "POST", path: WEBHOOK_PATH },
      function_id: "http::on-request",
    },
    webhook,
    {
      id: routeObserverId({
        description: webhook.description,
        id: webhook.id,
        input: HttpRequest,
        method: "POST",
        path: WEBHOOK_PATH,
      }),
    }
  ).pipe(Effect.orDie)
);

runMain(
  Layer.mergeAll(route, polling).pipe(
    Layer.provideMerge(
      serve(
        ...functionsLive,
        ...libraryLive,
        ...playbackLive,
        ...watchingLive,
        checkLive,
        webhookLive,
        onPlayLive,
        accountChangedLive
      )
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        plexTv.registered,
        discover.registered,
        metadata.registered,
        community.registered
      )
    ),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
