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

const entitled = (
  { provider, restriction }: Route,
  principal: Principal,
  now: number
) =>
  restriction === null ||
  (restriction !== undefined &&
    principal.entitlements?.some(
      (grant) => provider === grant.provider && granted(restriction, grant, now)
    ));

export const sameModel = (left: Model, right: Model) =>
  left.provider === right.provider && left.model === right.model;

/** Resolve across the full inventory before filtering, so an ambiguous alias cannot
 * silently switch providers or versions when a model is disabled or inaccessible. */
export const resolve = (
  routes: readonly Route[],
  name: string,
  provider?: string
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
  const [first] = matches;
  return first &&
    matches.every((r) => sameModel(r, first) && r.billing === first.billing)
    ? { provider: first.provider, model: first.model }
    : undefined;
};

export const catalog = (
  routes: readonly Route[],
  principal: Principal,
  now: number,
  exclusions: readonly Model[]
) => {
  const models: (Model & { enabled: boolean })[] = [];
  for (const route of routes) {
    const { provider, model } = route;
    if (
      route.inactive === true ||
      !named(provider) ||
      !named(model) ||
      !entitled(route, principal, now) ||
      !resolve(routes, model, provider) ||
      models.some((entry) => sameModel(route, entry))
    ) {
      continue;
    }
    models.push({
      provider,
      model,
      enabled: !exclusions.some((entry) => sameModel(route, entry)),
    });
  }
  return models;
};

export const authorized = (
  routes: readonly Route[],
  principal: Principal,
  now: number,
  exclusions: readonly Model[],
  target: Model,
  requested = target.model
) => {
  if (
    exclusions.some((entry) => sameModel(target, entry)) ||
    !resolve(routes, target.model, target.provider)
  ) {
    return [];
  }
  const candidates = routes.filter(
    (route) =>
      route.inactive !== true &&
      sameModel(target, route) &&
      entitled(route, principal, now)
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
