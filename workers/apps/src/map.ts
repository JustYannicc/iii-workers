// The map of what leaves through what. For each egress route one chain: the accounts whose traffic is
// set to take it, the apps that use them, the route and its exit nodes. What takes no route is a list.
// It says what is set, never that traffic went there: only the route's own worker knows whether it is
// up, and its word stands on the route.
import type {
  Diagram,
  DiagramEdge,
  DiagramNode,
  LeavingApp,
  TitledDiagram,
} from "./shapes.ts";
import { appTitle } from "./words.ts";

/** An account as the map needs it. */
export interface MapAccount {
  readonly account: string;
  /** The sign-in it belongs to, such as google; for a website, connect holds it to the site's id. */
  readonly service: string;
  readonly title: string;
  readonly needsPerson: boolean;
  /** The services it is turned on for. */
  readonly services: readonly string[];
  /** Whether a worker signs it in by its own steps, so that it is on no website. */
  readonly hasOwnSteps: boolean;
}

/** A service of connect as the map needs it. */
export interface MapService {
  /** Whether its accounts are signed in on a website, whose traffic web-sessions sends. */
  readonly isSite: boolean;
  /** The worker that serves it. */
  readonly owner?: string | undefined;
}

/** Where traffic is set to leave. */
export interface MapRouteSet {
  readonly egress?: string | undefined;
  readonly on_down: "direct" | "fail";
  readonly runs_on: "device" | "engine" | "hosted";
}

export interface MapSite {
  readonly accounts: readonly {
    readonly account: string;
    readonly route: MapRouteSet;
  }[];
  readonly id: string;
  readonly owner?: string | undefined;
  readonly route?: MapRouteSet | undefined;
}

export interface MapRoute {
  readonly exitNodes: readonly string[];
  /** Whether it goes on to its next exit node while the one in use is down. */
  readonly movesOn: boolean;
  readonly name: string;
  readonly state:
    | {
        /** The one it uses or waits for. */
        readonly exitNode: string;
        readonly reason?: string | undefined;
        readonly up: boolean;
      }
    | undefined;
}

/** What each worker said; `undefined` where it did not answer, an empty list where it has none. */
export interface MapParts {
  readonly accounts: readonly MapAccount[] | undefined;
  readonly routes: readonly MapRoute[] | undefined;
  readonly services: ReadonlyMap<string, MapService>;
  readonly sites: readonly MapSite[] | undefined;
}

/** The map: a picture per route, and the apps that take none. */
export interface Drawn {
  readonly direct: readonly LeavingApp[];
  /** Set to a browser that is not available: web-sessions refuses every call. */
  readonly nowhere: readonly LeavingApp[];
  readonly routes: readonly TitledDiagram[];
  /** Sites of which nobody said whether a route is set. */
  readonly unknown: readonly LeavingApp[];
}

const DIRECT = "direct";
const HERE: MapRouteSet = { on_down: "fail", runs_on: "engine" };

const idOf = (kind: string, ...names: readonly string[]) =>
  `${kind}:${JSON.stringify(names)}`;

/** One app's traffic to one place, with the accounts it is for: none for a site nobody signed in to. */
interface Leaving {
  readonly accounts: readonly MapAccount[];
  readonly app: string;
  readonly set: MapRouteSet | "unknown";
}

const routeNode = (name: string, routes: MapParts["routes"]): DiagramNode => {
  const known = routes?.find((route) => route.name === name);
  const said = () => {
    if (routes === undefined) {
      return "Its state could not be read";
    }
    if (known === undefined) {
      return "No such route on this engine";
    }
    if (known.state === undefined) {
      return "Its state is not known yet";
    }
    return known.state.up
      ? "Up"
      : `Down${known.state.reason === undefined ? "" : `: ${known.state.reason}`}`;
  };
  return {
    app: "tailscale",
    detail: said(),
    id: idOf("route", name),
    kind: "route",
    title: name,
  };
};

/** A route's exit nodes and the lines to them, the one in use told from the others. */
const exitsOf = ({ exitNodes, movesOn, name, state }: MapRoute): Diagram => {
  // One that does not move on keeps its first, whether or not it was looked at yet.
  const current = state?.exitNode ?? (movesOn ? undefined : exitNodes[0]);
  const all = [
    ...new Set([...exitNodes, ...(current === undefined ? [] : [current])]),
  ];
  return {
    edges: all.map((exit): DiagramEdge => {
      const edge = { from: idOf("route", name), to: idOf("exit", exit) };
      if (current === undefined || current === exit) {
        return edge;
      }
      return { ...edge, label: movesOn ? "stands by" : "not used" };
    }),
    // Whether one is online is only known while the route is up: its own node has to see it.
    nodes: all.map((exit): DiagramNode => {
      const node = {
        id: idOf("exit", exit),
        kind: "exit",
        title: exit,
      } as const;
      return state?.up === true && current === exit
        ? { ...node, detail: "Online" }
        : node;
    }),
  };
};

const accountNode = ({
  account,
  needsPerson,
  service,
  title,
}: MapAccount): DiagramNode => ({
  detail: needsPerson
    ? `${appTitle(service)}, needs you to sign in again`
    : appTitle(service),
  id: idOf("account", service, account),
  kind: "account",
  title,
});

interface Through extends Leaving {
  readonly set: MapRouteSet;
}

/** One app twice, where some of its accounts may leave directly instead and others may not. */
const appId = ({ app, set }: Through) => idOf("app", app, set.on_down);

/** Each app once: two websites of one worker may both be set to a route. */
const eachOnce = (through: readonly Through[]): readonly Through[] => {
  const apps = new Map<string, Through>();
  for (const leaving of through) {
    const id = appId(leaving);
    const accounts = new Set([
      ...(apps.get(id)?.accounts ?? []),
      ...leaving.accounts,
    ]);
    apps.set(id, { ...leaving, accounts: [...accounts] });
  }
  return [...apps.values()];
};

/** One route's chain, from the accounts to the exit nodes. */
const chainOf = (
  name: string,
  leavings: readonly Through[],
  routes: MapParts["routes"]
): Diagram => {
  const through = eachOnce(leavings);
  const known = routes?.find((route) => route.name === name);
  const exits = known === undefined ? { edges: [], nodes: [] } : exitsOf(known);
  // One account may be used by several apps that take this route.
  const accounts = new Map(
    through
      .flatMap((leaving) => leaving.accounts)
      .map(accountNode)
      .map((node) => [node.id, node])
  );
  const mayBeDirect = through.filter(({ set }) => set.on_down === "direct");
  return {
    edges: [
      ...through.flatMap((leaving) =>
        leaving.accounts.map(({ account, service }) => ({
          from: idOf("account", service, account),
          to: appId(leaving),
        }))
      ),
      ...through.map((leaving) => ({
        from: appId(leaving),
        to: idOf("route", name),
      })),
      ...exits.edges,
      ...mayBeDirect.map((leaving) => ({
        from: appId(leaving),
        label: "if it is down",
        to: DIRECT,
      })),
    ],
    nodes: [
      ...accounts.values(),
      ...through.map((leaving): DiagramNode => ({
        app: leaving.app,
        id: appId(leaving),
        kind: "app",
        title: appTitle(leaving.app),
      })),
      routeNode(name, routes),
      ...exits.nodes,
      ...(mayBeDirect.length === 0
        ? []
        : [
            {
              detail: "From where iii runs",
              id: DIRECT,
              kind: "exit",
              title: "Directly",
            } as const,
          ]),
    ],
  };
};

interface Use {
  readonly account: MapAccount;
  readonly service: string;
}

/** The site an account is signed in on; none for one that is on no website, or not known to be. */
const siteOf = (
  { account, service }: Use,
  { services, sites = [] }: Pick<MapParts, "services" | "sites">
): MapSite | undefined =>
  account.hasOwnSteps || services.get(service)?.isSite === false
    ? undefined
    : sites.find(({ id }) => id === account.service);

/** The route an account has of its own, which wins over its site's. */
const ownRoute = (site: MapSite, { account }: Use) =>
  site.accounts.find((entry) => entry.account === account.account)?.route;

/** Where one account's traffic for one service is set to leave. */
const setFor = (
  use: Use,
  parts: Pick<MapParts, "services" | "sites">
): Leaving["set"] => {
  const { account, service } = use;
  if (account.hasOwnSteps || parts.services.get(service)?.isSite === false) {
    // Its worker, or connect, sends it: no route can be set for that in web-sessions.
    return HERE;
  }
  const site = siteOf(use, parts);
  return site === undefined
    ? "unknown"
    : (ownRoute(site, use) ?? site.route ?? HERE);
};

/** What leaves an app that has accounts: those set to the same place together. */
const leavingOf = (
  app: string,
  used: readonly Use[],
  parts: Pick<MapParts, "services" | "sites">
): readonly Leaving[] => {
  const places = new Map<
    string,
    { readonly accounts: MapAccount[]; readonly set: Leaving["set"] }
  >();
  for (const use of used) {
    const set = setFor(use, parts);
    const key =
      set === "unknown"
        ? set
        : JSON.stringify([set.runs_on, set.egress, set.on_down]);
    const place = places.get(key);
    if (place === undefined) {
      places.set(key, { accounts: [use.account], set });
    } else if (!place.accounts.includes(use.account)) {
      place.accounts.push(use.account);
    }
  }
  return [...places.values()].map((place) => ({ app, ...place }));
};

const byTitle = (
  a: { readonly title: string },
  b: { readonly title: string }
) => a.title.localeCompare(b.title, "en");

/** The apps with their accounts, each app once. */
const listed = (leaving: readonly Leaving[]): readonly LeavingApp[] => {
  const apps = new Map<string, Set<MapAccount>>();
  for (const { accounts, app } of leaving) {
    apps.set(app, new Set([...(apps.get(app) ?? []), ...accounts]));
  }
  return [...apps]
    .map(([app, accounts]) => ({
      accounts: [...accounts].map(({ title }) => title),
      app,
      title: appTitle(app),
    }))
    .toSorted(byTitle);
};

const isThrough = (leaving: Leaving): leaving is Through =>
  leaving.set !== "unknown" &&
  leaving.set.runs_on === "engine" &&
  leaving.set.egress !== undefined;

const isDirect = ({ set }: Leaving) =>
  set !== "unknown" && set.runs_on === "engine" && set.egress === undefined;

export const mapOf = (parts: MapParts): Drawn => {
  const { accounts = [], routes, services, sites = [] } = parts;
  const used = new Map<string, Use[]>();
  for (const account of accounts) {
    for (const service of account.services) {
      const app = services.get(service)?.owner ?? service;
      const others = used.get(app);
      if (others === undefined) {
        used.set(app, [{ account, service }]);
      } else {
        others.push({ account, service });
      }
    }
  }
  // A site also leaves by its route for whoever is not signed in: drawn when no account shows it.
  const shown = new Set(
    [...used.values()].flat().flatMap((use) => {
      const site = siteOf(use, parts);
      return site === undefined || ownRoute(site, use) !== undefined
        ? []
        : [site.id];
    })
  );
  const visited = sites.flatMap(({ id, owner, route }): readonly Leaving[] =>
    route === undefined || shown.has(id)
      ? []
      : [{ accounts: [], app: owner ?? id, set: route }]
  );
  const leaving = [
    ...[...used].flatMap(([app, list]) => leavingOf(app, list, parts)),
    ...visited,
  ];
  const through = leaving.filter(isThrough);
  const names = new Set([
    ...(routes ?? []).map(({ name }) => name),
    ...through.flatMap(({ set }) => set.egress ?? []),
  ]);
  return {
    direct: listed(leaving.filter(isDirect)),
    nowhere: listed(
      leaving.filter(({ set }) => set !== "unknown" && set.runs_on !== "engine")
    ),
    routes: [...names].map((name) => ({
      diagram: chainOf(
        name,
        through.filter(({ set }) => set.egress === name),
        routes
      ),
      title: name,
    })),
    unknown: listed(leaving.filter(({ set }) => set === "unknown")),
  };
};
