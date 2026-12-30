// What passes through this worker is a person's own pages; keep it out of the engine's traces.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  changedLive,
  checkLive,
  forgetLive,
  keepAlive,
  renewEnding,
  listAccountsLive,
  signInLive,
} from "./account-functions.ts";
import {
  bringSignInLive,
  confirmBroughtLive,
  dropBroughtLive,
} from "./brought.ts";
import { stockBrowser } from "./browser-stock.ts";
import { downloadLive, jsonLive } from "./calls.ts";
import { connectSessions } from "./connect-store.ts";
import { discoverLive, discoveriesLive } from "./discovery.ts";
import { forHostLive } from "./egress.ts";
import { endSignInLive } from "./end-sign-in.ts";
import { registerLive, runLive } from "./functions.ts";
import {
  handOverCancelLive,
  handOverOnDoneLive,
  handOverStartLive,
  handOverStatusLive,
  handOversLayer,
} from "./hand-over.ts";
import { keptAtStart } from "./kept.ts";
import { movedToConnect } from "./move-sessions.ts";
import { pace } from "./pace.ts";
import { listRoutesLive } from "./routes-list.ts";
import { settings } from "./settings.ts";
import { canSignInLive, continueSignInLive } from "./sign-in-ready.ts";
import { signInResultsLayer } from "./sign-in-results.ts";
import { siteHostsLive } from "./site-hosts.ts";
import { discardLive } from "./unconfirmed-functions.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Acts as a person on a website that has no API for their account, in a browser already signed in, without any caller holding the login.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(
    serve(
      runLive,
      jsonLive,
      downloadLive,
      registerLive,
      siteHostsLive,
      listRoutesLive,
      listAccountsLive,
      signInLive,
      canSignInLive,
      continueSignInLive,
      endSignInLive,
      bringSignInLive,
      confirmBroughtLive,
      dropBroughtLive,
      checkLive,
      forgetLive,
      discardLive,
      changedLive,
      discoverLive,
      discoveriesLive,
      forHostLive,
      handOverStartLive,
      handOverStatusLive,
      handOverCancelLive,
      handOverOnDoneLive
    ),
    keepAlive.layer,
    renewEnding.layer,
    keptAtStart,
    movedToConnect
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        stockBrowser,
        signInResultsLayer,
        connectSessions,
        handOversLayer,
        pace,
        settings.layer
      )
    ),
    Layer.provide(worker)
  )
);
