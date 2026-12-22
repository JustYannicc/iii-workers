import { Effect } from "effect";
import { implement } from "iii-effect";

import { NotAllowed, siteHosts } from "./contracts.ts";
import { callerName } from "./owners.ts";
import { recentSiteEntries } from "./registry.ts";

export const siteHostsLive = implement(siteHosts, () =>
  Effect.gen(function* hosts() {
    if ((yield* callerName) !== "browser-hints") {
      return yield* new NotAllowed({
        site: "registry",
        reason: "Only browser-hints may list page hosts.",
      });
    }
    const entries = yield* recentSiteEntries("registry");
    return {
      sites: entries.map(({ owner, site }) => ({
        id: site.id,
        owner,
        hosts: site.origins
          .filter(
            (origin) =>
              site.sign_in_at?.[origin] !== undefined ||
              !Object.values(site.sign_in_at ?? {}).includes(origin)
          )
          .map((origin) => new URL(origin).hostname),
      })),
    };
  })
);
