import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { getPersonLive, listPeopleLive, searchPeopleLive } from "./people.ts";
import { service } from "./service.ts";
import { WarmedUp } from "./warm-up.ts";

const worker = layer({
  description:
    "Finds and reads the people a person keeps in Google Contacts, for any Google account connected through signalbox-connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(
    serve(searchPeopleLive, getPersonLive, listPeopleLive).pipe(
      Layer.provide(WarmedUp.layer)
    ),
    service.registered
  ).pipe(Layer.provide(worker))
);
