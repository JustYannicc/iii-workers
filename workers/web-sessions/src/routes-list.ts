// Which route each site and account is set to, for whoever draws it. Only what the person set: whether
// a route is up, and where its traffic leaves, is the tailscale worker's to say.
import { Effect } from "effect";
import { callerName, implement } from "iii-effect";

import { listRoutes, NotAllowed } from "./contracts.ts";
import { Operator } from "./owners.ts";
import { recentSiteEntries } from "./registry.ts";
import { settings } from "./settings.ts";
import type { Settings } from "./settings.ts";

const asSet = ({ on_down = "fail", ...route }: Settings["routes"][string]) => ({
  ...route,
  on_down,
});

/** A site's name and, in an entry for one account, the account's: it may hold a slash itself. */
const named = (key: string) => {
  const at = key.indexOf("/");
  return at === -1
    ? { site: key }
    : { account: key.slice(at + 1), site: key.slice(0, at) };
};

export const listRoutesLive = implement(listRoutes, () =>
  Effect.gen(function* routes() {
    if ((yield* callerName) !== "apps") {
      return yield* new NotAllowed({
        reason: "Only apps may list where sites are set to leave.",
        site: "registry",
      });
    }
    // Whoever runs the engine may pin a site to a worker: that wins over the one that registered it.
    const { owners: pinned } = yield* Operator;
    const owners = new Map(
      (yield* recentSiteEntries("registry")).map(({ owner, site }) => [
        site.id,
        pinned[site.id] ?? owner,
      ])
    );
    const { routes: set } = yield* settings.get;
    const entries = Object.entries(set).map(([key, route]) => ({
      ...named(key),
      route: asSet(route),
    }));
    const ids = new Set([...owners.keys(), ...entries.map(({ site }) => site)]);
    return {
      sites: [...ids].toSorted().map((id) => {
        const own = entries.filter(({ site }) => site === id);
        const owner = owners.get(id);
        const whole = own.find(({ account }) => account === undefined);
        const site = {
          accounts: own.flatMap(({ account, route }) =>
            account === undefined ? [] : [{ account, route }]
          ),
          id,
        };
        const owned = owner === undefined ? site : { ...site, owner };
        return whole === undefined ? owned : { ...owned, route: whole.route };
      }),
    };
  })
);
