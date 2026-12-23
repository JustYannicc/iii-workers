// What a website's sign-in can be asked for, as connect lists it: the addresses the site has, and
// the accounts of its app that have no website account yet.
import type { WebOptions } from "../web-readiness.ts";

/** A site's addresses, the one meant when none is named first. */
export const websiteHomes = (
  options: WebOptions | undefined
): readonly string[] => {
  const homes = options?.homes ?? [];
  return options?.default_home === undefined
    ? homes
    : [options.default_home, ...homes];
};

/** The app's accounts a website can be added for; none for a site that belongs to no app. */
export const freeApps = (
  options: WebOptions | undefined
): readonly string[] | undefined =>
  options?.apps?.flatMap(({ account, website }) =>
    website === undefined ? [account] : []
  );
