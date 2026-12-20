import type { Route, Scope } from "pool-routing";

import type { Model, Principal } from "./types.ts";

const named = (s: string) => s?.trim().length > 0;

const alive = (expiresAt: number, now: number) =>
  Number.isSafeInteger(expiresAt) && expiresAt > now;

export const verified = (principal: Principal, now: number) =>
  named(principal.caller) &&
  named(principal.credential) &&
  named(principal.team) &&
  alive(principal.expiresAt, now) &&
  Number.isSafeInteger(principal.maxConcurrent) &&
  principal.maxConcurrent > 0;

const granted = (required: Scope, actual: Scope, now: number) =>
  alive(required.expiresAt, now) &&
  alive(actual.expiresAt, now) &&
  named(required.organization) &&
  required.organization === actual.organization &&
  named(required.workspace) &&
  required.workspace === actual.workspace &&
  named(required.project) &&
  required.project === actual.project &&
  named(required.product) &&
  required.product === actual.product &&
  named(required.group) &&
  required.group === actual.group;

/** Exclusive deadline for disclosing this route from the current reading. */
export const entitledUntil = (
  { provider, restriction }: Route,
  principal: Principal,
  now: number
): number | undefined => {
  if (!alive(principal.expiresAt, now) || restriction === undefined) {
    return;
  }
  if (restriction === null) {
    return principal.expiresAt;
  }
  let until: number | undefined;
  for (const grant of principal.entitlements ?? []) {
    if (provider === grant.provider && granted(restriction, grant, now)) {
      until = Math.min(
        until ?? principal.expiresAt,
        restriction.expiresAt,
        grant.expiresAt
      );
    }
  }
  return until;
};

export const sameModel = (left: Model, right: Model) =>
  left.provider === right.provider && left.model === right.model;

/** Resolve across the full inventory before filtering, so an ambiguous alias cannot
 * silently switch providers or versions when a model is disabled or inaccessible. */
export const resolve = (
  routes: readonly Route[],
  name: string,
  provider?: string,
  billing?: "quota"
) => {
  if (!named(name)) {
    return;
  }
  const matches = routes.filter(
    (r) =>
      r.inactive !== true &&
      (provider === undefined || r.provider === provider) &&
      (name === r.model || r.aliases.includes(name))
  );
  // Billing can narrow the accounts for one model, never disambiguate a name.
  const first = billing
    ? matches.find((r) => r.billing === billing)
    : matches[0];
  return first &&
    matches.every(
      (r) =>
        sameModel(r, first) &&
        (billing === "quota" || r.billing === first.billing)
    )
    ? { provider: first.provider, model: first.model }
    : undefined;
};

export const catalogSnapshot = (
  routes: readonly Route[],
  principal: Principal,
  now: number,
  exclusions: readonly Model[],
  includeProvider?: (provider: string) => boolean,
  view: "policy" | "quota" | "default" = "policy"
) => {
  let validUntil = principal.expiresAt;
  const providers = new Map<string, boolean>();
  const models: (Model & { enabled: boolean })[] = [];
  for (const route of routes) {
    const { provider, model } = route;
    // Policy must cover anything either discovery mode can offer.
    const billing =
      view === "quota" || (view === "policy" && route.billing === "quota")
        ? "quota"
        : undefined;
    const until = entitledUntil(route, principal, now);
    if (
      route.inactive === true ||
      (billing && route.billing !== billing) ||
      !named(provider) ||
      !named(model) ||
      until === undefined ||
      !resolve(routes, model, provider, billing)
    ) {
      continue;
    }
    if (includeProvider && !providers.has(provider)) {
      providers.set(provider, includeProvider(provider));
    }
    if (providers.get(provider) === false) {
      continue;
    }
    // Several accounts can contribute to the same catalog entry.
    validUntil = Math.min(validUntil, until);
    if (models.some((entry) => sameModel(route, entry))) {
      continue;
    }
    models.push({
      provider,
      model,
      enabled: !exclusions.some((entry) => sameModel(route, entry)),
    });
  }
  return { models, validUntil };
};

export const catalog = (
  routes: readonly Route[],
  principal: Principal,
  now: number,
  exclusions: readonly Model[]
) => catalogSnapshot(routes, principal, now, exclusions).models;

export const authorized = (
  routes: readonly Route[],
  principal: Principal,
  now: number,
  exclusions: readonly Model[],
  target: Model,
  requested = target.model,
  billing?: "quota"
) => {
  if (
    exclusions.some((entry) => sameModel(target, entry)) ||
    !resolve(routes, target.model, target.provider, billing)
  ) {
    return [];
  }
  const candidates = routes.filter(
    (route) =>
      route.inactive !== true &&
      (!billing || route.billing === billing) &&
      sameModel(target, route) &&
      entitledUntil(route, principal, now) !== undefined
  );
  // A restricted spelling does not authorize an otherwise accessible version.
  return requested === target.model ||
    candidates.some((r) => r.aliases.includes(requested))
    ? candidates
    : [];
};

/** The gateway validates service=true against its trusted slot descriptors.
 * A disconnected reading alone must never confer inactive status. */
export const matchesInactive = (
  routes: readonly Route[],
  accounts: ReadonlySet<string>,
  provider?: string
) => {
  const missing = new Set(accounts);
  for (const route of routes) {
    if (route.inactive !== true) {
      if (accounts.has(route.account)) {
        return false;
      }
      continue;
    }
    if (
      route.provider !== "gemini-api" ||
      route.billing !== "metered" ||
      route.connected ||
      route.healthy ||
      !missing.delete(route.account)
    ) {
      return false;
    }
  }
  return (
    (provider !== undefined && provider !== "gemini-api") || missing.size === 0
  );
};
