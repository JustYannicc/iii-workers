// The worker for the proof on a scratch engine: everything src/index.ts serves, the signed-in door
// through web-sessions included, with ASVZ's public origins moved to a loopback port nothing
// listens on. A request that went direct would fail there; one through the route's proxy reaches
// the proof's stand-in (live/stand-ins.ts). Nothing reaches ASVZ.
//
//   ASVZ_EGRESS_ROUTE=home node --import ../../scripts/engine-check.ts \
//     --env-file=../../.env live/worker.ts
import "iii-effect/private";
import { once } from "node:events";
import { createServer } from "node:net";

import { Layer, Schema } from "effect";
import { layer, runMain } from "iii-effect";

import { proofsLayer } from "../src/egress.ts";
import { functions } from "../src/functions.ts";
import { publicLayer } from "../src/http.ts";
import { paceLayer } from "../src/pace.ts";
import { egressRouteFromEnvironment } from "../src/route.ts";
import { sessionLive } from "../src/session.ts";
import { settings } from "../src/settings.ts";
import { siteRegistered } from "../src/site.ts";

// A loopback port taken and let go again: nothing listens there, so only the proxy can answer.
const closed = createServer();
closed.listen(0, "127.0.0.1");
await once(closed, "listening");
const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
  closed.address()
);
closed.close();
await once(closed, "close");
const NOWHERE = `http://127.0.0.1:${port}`;

runMain(
  functions.pipe(
    Layer.provide(
      Layer.mergeAll(
        publicLayer({ schalter: `${NOWHERE}/tn-api/api`, www: NOWHERE }),
        sessionLive,
        paceLayer(),
        proofsLayer(),
        siteRegistered
      ).pipe(Layer.provideMerge(egressRouteFromEnvironment))
    ),
    Layer.provide(settings.layer),
    Layer.provide(
      layer({
        description: "asvz, for the proof on a scratch engine.",
        name: "asvz",
        version: "0.0.0",
      })
    )
  )
);
