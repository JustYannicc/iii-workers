import type { FunctionRow as Registered } from "agent-guard/contracts";

import type { Mapping } from "./settings.ts";

type FunctionRow = typeof Registered.Type;

export interface Service {
  readonly id: string;
  readonly owner?: string | undefined;
  readonly accounts: readonly string[];
  readonly vendor_host?: string | undefined;
  readonly vendor_sites?: readonly string[] | undefined;
  readonly vendor_reads?: readonly string[] | undefined;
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
  mode: "list" | "default_deny",
  extra: readonly Mapping[] = []
): Catalog => {
  const configured = new Set(extra.map(({ worker }) => worker));
  const named = new Set(extra.flatMap(({ reads }) => reads));
  const groups = groupFunctions(rows, namespace, mode, named);
  const index = new Map<string, Match>();
  const ambiguous = new Set<string>();
  const scoped = new Set<string>();
  const add = (
    site: string,
    worker: string,
    connected: boolean,
    reads?: readonly string[]
  ) => {
    const [host, prefix, remainder] = site.split("/");
    if (
      host === undefined ||
      remainder !== undefined ||
      (prefix !== undefined && !/^[a-z][a-z0-9-]{0,63}$/u.test(prefix))
    ) {
      return;
    }
    const functions = groups.get(worker);
    const domain = canonical(host);
    const key = prefix === undefined ? domain : `${domain}/${prefix}`;
    // A scoped declaration rules out whole-host hints, even when that
    // service has no usable functions or account on this turn.
    if (prefix !== undefined) {
      scoped.add(domain);
      index.delete(domain);
    }
    if (
      !functions ||
      scoped.has(key) ||
      domain.length > 253 ||
      !dns.test(domain) ||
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
    // Grants can be independent even when a worker and its host are shared.
    const eligible =
      reads === undefined
        ? functions
        : functions.filter((fn) => reads.includes(fn.function_id));
    const enabled = new Set(
      previous?.connected === true ? previous.functions : []
    );
    if (connected) {
      for (const fn of eligible) {
        enabled.add(fn);
      }
    }
    index.set(key, {
      worker,
      connected: enabled.size > 0,
      functions: enabled.size > 0 ? [...enabled] : eligible,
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
    if (service.owner === undefined) {
      continue;
    }
    const single =
      service.vendor_host === undefined ? [] : [service.vendor_host];
    for (const site of service.vendor_sites ?? single) {
      add(
        site,
        service.owner,
        service.accounts.length > 0,
        service.vendor_reads
      );
    }
  }
  for (const { host, reads, worker } of extra) {
    add(host, worker, true, reads);
  }
  for (const [worker, group] of groups) {
    // Explicit product sites supersede incidental URLs in descriptions.
    if (
      configured.has(worker) ||
      services.some(
        (service) =>
          service.owner === worker &&
          (service.vendor_sites !== undefined ||
            service.vendor_host !== undefined)
      )
    ) {
      continue;
    }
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

// Some vendors put app registration and keys on the product host itself.
const setupPage =
  /^(?:\/(?:setup|developers?|apps\/admin|account\/tokens|portal\/registration)|.*\/(?:api[-_]keys?|settings|credentials))(?:\/|$)/iu;
export const destination = (url: string) => {
  const page = URL.parse(url);
  if (
    !page ||
    !["http:", "https:"].includes(page.protocol) ||
    setupPage.test(page.pathname)
  ) {
    return;
  }
  const host = canonical(page.hostname);
  const [, segment] = page.pathname.split("/", 2);
  return { host, pathname: page.pathname, scoped: `${host}/${segment}` };
};
export const lookup = (catalog: Catalog, url: string) => {
  const page = destination(url);
  if (!page) {
    return;
  }
  const { host } = page;
  const site = catalog.has(page.scoped) ? page.scoped : host;
  const match = catalog.get(site);
  if (match?.connected !== true) {
    return;
  }
  // Only the registered site key survives. Other path words rank functions.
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
    site,
    worker,
    login: signIn.test(page.pathname),
    hint: `${worker} is already connected. Try ${picks.join(" or ")}. You can keep using this website. If needed, label the next call “Function missing” or “Worker failed”.`,
  };
};

const groupFunctions = (
  rows: readonly FunctionRow[],
  namespace: string,
  mode: "list" | "default_deny",
  named: ReadonlySet<string>
) => {
  const groups = new Map<string, FunctionRow[]>();
  for (const fn of rows) {
    if (
      fn.namespace !== namespace ||
      !name.test(fn.worker) ||
      !fn.function_id.startsWith(`${fn.worker}::`) ||
      !id.test(fn.function_id) ||
      fn.function_id.length > 100 ||
      // Some stock workers omit read marks. The operator names their reads, and the guard has to
      // list them as such too.
      !(
        fn.says_it_reads ||
        (named.has(fn.function_id) &&
          fn.standing === "reads" &&
          // The guard refuses such a call until the worker marks it itself.
          fn.needs_read_only_mark !== true &&
          (fn.decided_by === "person" || fn.decided_by === "definition"))
      )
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
