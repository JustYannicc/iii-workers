// One `grantExclusions` feed made from several: the vault's journal, a grant
// coordinator, anything else that must keep an account out for a while.
import { Effect } from "effect";
import type { SqlClient } from "effect/sql";

import type { Slot } from "./types.ts";

/** What `RouterOptions.grantExclusions` takes. */
type Feed = Effect.Effect<readonly Slot[], unknown, SqlClient.SqlClient>;

/**
 * Every exclusion any source reports, each exact entry once. It fails when
 * any source fails, so a source that cannot answer refuses admission and
 * sends instead of letting the others decide alone (as `unavailable`,
 * unless the source failed with a routing refusal of its own, which passes
 * through). The sources run one after another inside the router's
 * transaction, after the pool row lock. An any-provider entry
 * (`anyProvider`) and an exact slot on the same account are different
 * entries and both stay: only identical provider-and-account pairs
 * collapse, so nothing a source excludes is lost. It takes at least one
 * source, since configuring a feed marks the pool one way.
 */
export const anyExclusion = (first: Feed, ...rest: readonly Feed[]): Feed =>
  Effect.all([first, ...rest]).pipe(
    Effect.map((feeds) => {
      const union = new Map<string, Slot>();
      for (const { provider, account } of feeds.flat()) {
        union.set(JSON.stringify([provider, account]), { provider, account });
      }
      return [...union.values()];
    })
  );
