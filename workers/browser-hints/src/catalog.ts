import type { FunctionRow as Registered } from "agent-guard/contracts";

type FunctionRow = typeof Registered.Type;

export interface Service {
  readonly id: string;
  readonly owner?: string | undefined;
  readonly accounts: readonly string[];
  readonly vendor_host?: string | undefined;
}
export interface Site {
  readonly id: string;
  readonly owner: string;
  readonly hosts: readonly string[];
}
export interface Match {
  readonly worker: string;
  readonly connected: boolean;
  readonly functions: readonly FunctionRow[];
}
export type Catalog = ReadonlyMap<string, Match>;

const name = /^[a-z][a-z0-9-]{0,62}$/u;
const id = /^[a-z][a-z0-9-]*(?:::[a-z0-9_-]+)+$/u;
const dns =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/u;
const links = /https:\/\/(?<host>[a-z0-9.-]+)(?=[/\s]|$)/gu;
const canonical = (host: string) => host.toLowerCase().replace(/\.$/u, "");

// Only use links whose host names this worker. A URL mentioned in an example
// for another service must not turn that service into this worker's website.
const describedHosts = (fn: FunctionRow) => {
  const hosts = [];
  for (const link of fn.description.matchAll(links)) {
    const host = link.groups?.host;
    if (host?.split(".").at(-2) === fn.worker) {
      hosts.push(host);
    }
  }
  return hosts;
};

export const buildCatalog = (
  rows: readonly FunctionRow[],
  services: readonly Service[],
  sites: readonly Site[],
  namespace: string,
  mode: "list" | "default_deny"
): Catalog => {
  const groups = groupFunctions(rows, namespace, mode);
  const index = new Map<string, Match>();
  const ambiguous = new Set<string>();
  const add = (host: string, worker: string, connected: boolean) => {
    const functions = groups.get(worker);
    const key = canonical(host);
    if (
      !functions ||
      key.length > 253 ||
      !dns.test(key) ||
      ambiguous.has(key)
    ) {
      return;
    }
    const previous = index.get(key);
    if (previous && previous.worker !== worker) {
      index.delete(key);
      ambiguous.add(key);
      return;
    }
    index.set(key, {
      worker,
      connected: connected || previous?.connected === true,
      functions,
    });
  };
  for (const site of sites) {
    const connected = services.some(
      (s) => s.id === site.id && s.owner === site.owner && s.accounts.length > 0
    );
    for (const host of site.hosts) {
      add(host, site.owner, connected);
    }
  }
  for (const service of services) {
    const host = service.vendor_host;
    if (host !== undefined && service.owner !== undefined) {
      add(host, service.owner, service.accounts.length > 0);
    }
  }
  for (const [worker, group] of groups) {
    for (const fn of group) {
      for (const host of describedHosts(fn)) {
        if (!index.has(host)) {
          add(
            host,
            worker,
            services.some(
              (service) =>
                service.owner === worker &&
                service.id === worker &&
                service.accounts.length > 0
            )
          );
        }
      }
    }
  }
  return index;
};

const terms = /[a-z]{3,}/gu;
const common = /::(?:list|search|get)$/u;
const signIn = /(?:^|\/)(?:log[-_]?in|sign[-_]?in|sessions\/new)(?:\/|$)/iu;

export const destination = (url: string) => {
  const page = URL.parse(url);
  if (!page || !["http:", "https:"].includes(page.protocol)) {
    return;
  }
  return { host: canonical(page.hostname), pathname: page.pathname };
};
export const lookup = (catalog: Catalog, url: string) => {
  const page = destination(url);
  if (!page) {
    return;
  }
  const { host } = page;
  const match = catalog.get(host);
  if (match?.connected !== true) {
    return;
  }
  // Path words only rank existing function IDs. No text from the page or a
  // description goes into a hint, a log, or the per-turn state.
  const words = new Set(page.pathname.slice(0, 512).toLowerCase().match(terms));
  const score = (fn: FunctionRow) => {
    const tokens = new Set(
      `${fn.function_id} ${fn.description}`.toLowerCase().match(terms)
    );
    let rank = common.test(fn.function_id) ? 1 : 0;
    for (const word of words) {
      if (tokens.has(word)) {
        rank += 2;
      }
    }
    return rank;
  };
  const picks = match.functions
    .map((fn) => ({ function_id: fn.function_id, rank: score(fn) }))
    .toSorted(
      (a, b) => b.rank - a.rank || a.function_id.localeCompare(b.function_id)
    )
    .slice(0, 2)
    .map((fn) => fn.function_id);
  const { worker } = match;
  return {
    host,
    worker,
    login: signIn.test(page.pathname),
    hint: `${worker} is already connected. Try ${picks.join(" or ")}. You can keep using this website. If needed, label the next call “Function missing” or “Worker failed”.`,
  };
};

const groupFunctions = (
  rows: readonly FunctionRow[],
  namespace: string,
  mode: "list" | "default_deny"
) => {
  const groups = new Map<string, FunctionRow[]>();
  for (const fn of rows) {
    if (
      fn.namespace !== namespace ||
      !name.test(fn.worker) ||
      !fn.function_id.startsWith(`${fn.worker}::`) ||
      !id.test(fn.function_id) ||
      fn.function_id.length > 100 ||
      !fn.says_it_reads
    ) {
      continue;
    }
    if (
      fn.standing !== "reads" &&
      fn.standing !== "reviewed_mark" &&
      !(mode === "list" && fn.standing === "unclassified")
    ) {
      continue;
    }
    const group = groups.get(fn.worker) ?? [];
    group.push(fn);
    groups.set(fn.worker, group);
  }
  return groups;
};
