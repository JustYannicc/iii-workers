// The sites this worker registers with web-sessions: one for each network on this machine that
// signs in in a browser (X), so a hand-over can open its sign-in page. A site here is only ever a
// sign-in: the worker runs no steps and calls no endpoint on it. Its pages describe the site to
// web-sessions and hold the tab nowhere: the person may go anywhere in it, and only the network's
// signed-in page (`done`, on one of its origins) has its cookies read. web-sessions takes it only from this worker where whoever runs the engine
// pinned the site to it (`WEB_SESSIONS_SITE_OWNERS`).
import { Effect, Layer } from "effect";
import { defineSite } from "web-sessions/site";

import { Machine } from "./machine.ts";
import { networkOf } from "./networks/index.ts";
import type { BrowserSignIn } from "./networks/network.ts";

/** The site of a network that signs in in a browser, as web-sessions keeps it. */
export const siteFor = (label: string, signIn: BrowserSignIn) =>
  defineSite({
    endpoints: [],
    id: signIn.site,
    name: label,
    origins: [...signIn.origins],
    pages: [...signIn.pages],
    signed_in: signIn.signedIn,
  });

/** Each such site of the networks this machine bridges, registered in the background at start. */
export const sitesRegistered = Layer.unwrap(
  Effect.gen(function* registering() {
    const { bridges } = yield* Machine;
    const sites = bridges.flatMap((bridge) => {
      const network = networkOf(bridge.network);
      return network.browserSignIn === undefined
        ? []
        : [siteFor(network.label, network.browserSignIn).registered];
    });
    return Layer.mergeAll(Layer.empty, ...sites);
  })
);
