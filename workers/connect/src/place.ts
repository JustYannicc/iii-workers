// Where connect is, read from both settings that say so, so no caller can judge a site by
// public_url alone.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { publicUrl } from "./accounts.ts";
import { settings } from "./settings.ts";
import { placeOf, tailnetOf } from "./sites.ts";

/**
 * Connect's place from public_url and tailnet_url. A tailnet_url that is not a tailnet origin
 * counts as unset, and the invocation's wide event says why, never what it held.
 */
export const ownPlace = Effect.gen(function* ownPlace() {
  const base = yield* publicUrl;
  const { tailnet_url: tailnetUrl } = yield* settings.get;
  const read = tailnetOf(tailnetUrl);
  if (read.kind === "ignored") {
    const log = yield* Effect.serviceOption(EvlogLogger);
    if (log._tag === "Some") {
      log.value.set({ connect: { tailnet_url_ignored: read.why } });
    }
  }
  return placeOf(base, tailnetUrl);
});
