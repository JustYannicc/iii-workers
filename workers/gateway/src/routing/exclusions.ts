// One `grantExclusions` feed made from several: the vault's journal, a grant
// coordinator, anything else that must keep an account out for a while.
import { Effect } from "effect";

import type { Exclusion, RouterOptions } from "./types.ts";

/** Each exact entry of these feeds once, as `anyExclusion` joins them. */
export const union = (feeds: readonly (readonly Exclusion[])[]) => {
  const entries = new Map<string, Exclusion>();
  for (const { provider, account, renewing } of feeds.flat()) {
    const key = JSON.stringify([provider, account]);
    const known = entries.get(key);
    entries.set(key, {
      provider,
      account,
      ...(renewing && (!known || known.renewing) && { renewing }),
    });
  }
  return [...entries.values()];
};

/** What `RouterOptions.grantExclusions` takes. */
type Feed = NonNullable<RouterOptions["grantExclusions"]>;

/**
 * Every exclusion any source reports, each exact entry once. It fails when
 * any source fails, so a source that cannot answer refuses admission and
 * sends instead of letting the others decide alone (as `unavailable`,
 * unless the source failed with a routing refusal of its own, which passes
 * through). The sources run one after another inside the router's
 * transaction, after the pool row lock. An any-provider entry
 * (`anyProvider`) and an exact slot on the same account are different
 * entries and both stay: only identical provider-and-account pairs
 * collapse, so nothing a source excludes is lost. A collapsed pair counts as
 * `renewing` only if every source says so. It takes at least one
 * source, since configuring a feed marks the pool one way.
 */
export const anyExclusion = (first: Feed, ...rest: readonly Feed[]): Feed =>
  Effect.map(Effect.all([first, ...rest]), union);
