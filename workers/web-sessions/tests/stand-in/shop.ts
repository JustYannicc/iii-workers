// The stand-in site's own worker, as a real site's service worker is: it describes the site to
// web-sessions and the website account to connect. For the proof on a scratch engine alone.
import { defineService } from "connect/service";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import { defineSite } from "../../src/site.ts";
import { describeStandIn } from "./site.ts";

const origin = process.argv[2] ?? "http://127.0.0.1:4719";

const site = defineSite({
  ...describeStandIn(origin),
  // Where its account page says whose it is.
  signed_in_as: { css: "[data-user]" },
});
const web = defineService({
  api: { base_url: origin },
  auth: { site: "stand-in", type: "web_session" },
  id: "stand-in",
  name: "Stand-in Shop",
});

runMain(
  Layer.mergeAll(site.registered, web.registered).pipe(
    Layer.provide(
      layer({
        description: "The stand-in shop",
        name: "stand-in",
        version: "0.0.0",
      })
    )
  )
);
