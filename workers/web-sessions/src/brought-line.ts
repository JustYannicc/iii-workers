// Which request of a site's own pages holds the sign-in, for a person who copies one from their own
// browser. A copied command holds the cookies of one address. Most sites keep the sign-in where
// their pages are, so any page's request will do. One whose pages fetch the account's token from a
// host of its own has it there, and a page's request would hold none of it.
import type { Site } from "./contracts.ts";

/** A request as a browser lists it: the last part of its path, and the host it goes to. */
export interface BroughtLine {
  readonly host: string;
  readonly name: string;
}

/** The request to copy where it is not a page's; none where any page's will do, or none is known. */
export const broughtLine = (site: Site): BroughtLine | undefined => {
  for (const { auth = [] } of site.apis ?? []) {
    for (const one of auth) {
      // A token traded for a one-use code comes from a sign-in no single request shows.
      if (
        "token" in one &&
        one.only !== "visitor" &&
        one.token.code_from === undefined &&
        one.token.origin !== undefined &&
        !site.origins.includes(one.token.origin)
      ) {
        const { hostname, pathname } = new URL(
          one.token.path,
          one.token.origin
        );
        const name = pathname.split("/").findLast((part) => part !== "");
        if (name !== undefined) {
          return { host: hostname, name };
        }
      }
    }
  }
  return undefined;
};
