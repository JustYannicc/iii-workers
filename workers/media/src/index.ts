import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { announceLive } from "./announce.ts";
import {
  captionsLive,
  detailsLive,
  downloadLive,
  transcriptLive,
} from "./handlers.ts";
import { hostLive } from "./host.ts";
import { jobsLive } from "./jobs.ts";
import { storeLive } from "./kept.ts";
import { redirectsLive } from "./redirects.ts";
import { settings } from "./settings.ts";
import { onJobLive, statusLive } from "./status.ts";
import { storageLive } from "./storage.ts";
import { toolsLive } from "./tools.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  connections: manifest.connections,
  description:
    "Gets video and audio from a link - its details, the file, its captions and its speech put into words.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(
    detailsLive,
    captionsLive,
    transcriptLive,
    downloadLive,
    statusLive,
    onJobLive
  ).pipe(
    Layer.provide([jobsLive, storeLive, toolsLive, storageLive, redirectsLive]),
    Layer.provide([announceLive, settings.layer, hostLive]),
    Layer.provide(worker)
  )
);
