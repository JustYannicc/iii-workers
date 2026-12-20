// Where connect is, read from both settings that say so, so no caller can judge a site by
// public_url alone.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { publicUrl, tailnetUrl } from "./accounts.ts";
import { placeOf, tailnetOf } from "./sites.ts";

/**
 * Connect's place from public_url and tailnet_url. A tailnet_url that is not a tailnet origin
 * counts as unset, and the invocation's wide event says why, never what it held.
 */
export const ownPlace = Effect.gen(function* ownPlace() {
  const base = yield* publicUrl;
  const tailnet = yield* tailnetUrl;
  const read = tailnetOf(tailnet);
  if (read.kind === "ignored") {
    const log = yield* Effect.serviceOption(EvlogLogger);
    if (log._tag === "Some") {
      log.value.set({ connect: { tailnet_url_ignored: read.why } });
    }
  }
  return placeOf(base, tailnet);
});

/**
 * Where the Allow page is (connect's delivery pages): on connect's tailnet address when
 * tailnet_url is one, else at public_url; and whether that address is on a tailnet at all, the
 * only place a Tailscale login can come from.
 */
export const allowPlace = Effect.gen(function* allowPlace() {
  const base = yield* publicUrl;
  const tailnet = yield* tailnetUrl;
  if (tailnetOf(tailnet).kind === "set") {
    return { base: new URL(tailnet.trim()).origin, onTailnet: true };
  }
  return { base, onTailnet: placeOf(base, "").tailnet !== undefined };
});
