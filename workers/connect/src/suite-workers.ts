// Whose the services of a suite are. Any worker can describe a service in any suite, with nothing
// but the provider's own addresses, and its account's access is then the whole suite's. So the
// page ticks by itself only what comes from a worker that belongs to the suite, and says of any
// other whose it is and what it could use. An import and a site's sign-in turn on by themselves
// only what belongs, too.
import { Effect } from "effect";
import type { Types } from "effect";

import { suiteOf } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { closedToWorkers } from "./declared-entries.ts";
import { isOwnId } from "./own-services.ts";
import { namedFor, ownersOf, PinnedOwners } from "./service-owners.ts";
import { atSite } from "./sites.ts";

/**
 * The workers of the suites that several share, by suite. A new one is added here; until then its
 * service starts unticked. One that a deployment made itself belongs once whoever runs the engine
 * names it (CONNECT_SERVICE_OWNERS).
 */
const WORKERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["atlassian", new Set(["confluence", "jira", "jira-service-management"])],
  [
    "google",
    new Set([
      "gmail",
      "google-admin",
      "google-calendar",
      "google-contacts",
      "google-docs",
      "google-drive",
      "google-forms",
      "google-meet",
      "google-photos",
      "google-sheets",
      "google-slides",
      "youtube",
    ]),
  ],
  ["zoho", new Set(["zoho-people"])],
]);

/** Hosts where a provider answers for more than one of its products, whichever are here now. */
const FOR_SEVERAL: ReadonlySet<string> = new Set([
  "api.atlassian.com",
  "www.googleapis.com",
]);

/** A worker's name as the page may say it: one that could pass for a sentence is not said. */
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/iu;

/** What connect knows of services beside each other: whole suites, since they are compared. */
export interface Known {
  /** Whoever runs the engine named its worker, or declared it, or it is connect's own. */
  readonly isVouchedFor: (id: string) => boolean;
  readonly owners: ReadonlyMap<string, string>;
  readonly services: readonly Service[];
}

/** Whose these services are, and which of them whoever runs the engine vouches for. */
export const knownAmong = Effect.fn("connect.knownAmong")(function* knownAmong(
  services: readonly Service[],
  listing?: {
    readonly stored: ReadonlyMap<string, string>;
    readonly declared: ReadonlySet<string>;
  }
) {
  const pinned = yield* PinnedOwners;
  const owners = yield* ownersOf(
    services.map(({ id }) => id),
    listing?.stored
  );
  const vouched = new Set<string>();
  for (const { id } of services) {
    if (
      Object.hasOwn(pinned, id) ||
      // Connect's own service has no worker, and nobody else can describe it (own-services.ts).
      isOwnId(id) ||
      (listing?.declared.has(id) ?? (yield* closedToWorkers(id)))
    ) {
      vouched.add(id);
    }
  }
  return {
    isVouchedFor: (id: string) => vouched.has(id),
    owners,
    services,
  } satisfies Known;
});

const membersOf = (service: Service, { services }: Known) =>
  services.filter((other) => suiteOf(other) === suiteOf(service));

/** Whether a service comes from a worker that belongs to its suite: an unknown worker does not. */
export const belongs = (service: Service, known: Known): boolean => {
  if (known.isVouchedFor(service.id)) {
    return true;
  }
  const owner = known.owners.get(service.id);
  if (owner === undefined) {
    return false;
  }
  const suite = suiteOf(service);
  const workers = WORKERS.get(suite);
  if (workers !== undefined) {
    return workers.has(owner);
  }
  return (
    // The suite is its own: named for it, or with nobody else's service in it.
    namedFor(owner, suite) ||
    membersOf(service, known).every(({ id }) => known.owners.get(id) === owner)
  );
};

/** The hosts a request of the service can go to: connect holds it to them, never to a path. */
const hostsOf = (given: Service): readonly string[] => {
  const { api } = atSite(given, given.site?.example);
  return [api.base_url, ...(api.media_origins ?? [])].flatMap(
    (address) => URL.parse(address)?.host ?? []
  );
};

/** The one other service whose hosts are all this one's, or none where it reaches further. */
const couldUse = (service: Service, known: Known): string | undefined => {
  const others = membersOf(service, known).filter((other) =>
    belongs(other, known)
  );
  const reached = new Set<string>();
  for (const host of hostsOf(service)) {
    const there = others.filter((other) => hostsOf(other).includes(host));
    if (there.length === 0 || FOR_SEVERAL.has(host)) {
      return undefined;
    }
    for (const { name } of there) {
      reached.add(name);
    }
  }
  const [only, another] = reached;
  return another === undefined ? only : undefined;
};

interface AddedBy {
  readonly could_use?: string;
  readonly worker?: string;
}

/**
 * Who added a service to a suite that is not that worker's, and what it could use as the person;
 * nothing for one that belongs there. Only of a sign-in that serves several: elsewhere a service
 * has its sign-in to itself.
 */
export const addedBy = (
  service: Service,
  known: Known
): AddedBy | undefined => {
  if (
    service.auth.type !== "oauth2" ||
    (service.suite === undefined && membersOf(service, known).length < 2) ||
    belongs(service, known)
  ) {
    return undefined;
  }
  const by: Types.Mutable<AddedBy> = {};
  const owner = known.owners.get(service.id);
  if (owner !== undefined && NAME.test(owner)) {
    by.worker = owner;
  }
  const use = couldUse(service, known);
  if (use !== undefined) {
    by.could_use = use;
  }
  return by;
};
