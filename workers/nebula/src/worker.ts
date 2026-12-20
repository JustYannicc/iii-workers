import { Layer } from "effect";
import { serve } from "iii-effect";

import {
  describeFollowingLive,
  describeMembershipChangeLive,
  nebulaLive,
  sending,
  spending,
  watchingLive,
} from "./functions.ts";
import { web } from "./service.ts";
import { nebula } from "./site.ts";

// Serve the handlers and register both descriptions on the same worker.
export const live = Layer.mergeAll(
  serve(
    ...watchingLive,
    ...nebulaLive,
    describeMembershipChangeLive,
    describeFollowingLive
  ),
  web.registered,
  nebula.registered,
  spending,
  sending
);
