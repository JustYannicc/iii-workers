// Run on a scratch engine with live/stand-ins.ts serving web-sessions.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import { functions } from "../src/functions.ts";
import { paceLayer } from "../src/pace.ts";
import { publicLayer, sessionLive } from "../src/session.ts";
import { settings } from "../src/settings.ts";
import { siteRegistered } from "../src/site.ts";

runMain(
  functions.pipe(
    Layer.provide(
      Layer.mergeAll(publicLayer, sessionLive, paceLayer(), siteRegistered)
    ),
    Layer.provide(settings.layer),
    Layer.provide(
      layer({
        description: "Serves ASVZ against a stand-in on a scratch engine.",
        name: "asvz",
        version: "0.0.0",
      })
    )
  )
);
