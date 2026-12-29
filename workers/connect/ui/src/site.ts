import { portalOf } from "../../src/identity-center-portal.ts";
import {
  insideHost,
  hasHostLabels,
  isLabel,
  isRegion,
  typedAddress,
} from "../../src/site-rules.ts";
import type { GetItRow, SuiteRow } from "./suites.ts";

const DETERMINER = /^(?:your|the) /iu;

export const fieldName = (name: string): string =>
  DETERMINER.test(name)
    ? name.charAt(0).toLowerCase() + name.slice(1)
    : `the ${name}`;

// A device of a tailnet may name a port; connect judges whether the tailnet is its own.
const TAILNET_DEVICE = /^(?:[a-z0-9-]+\.){2}ts\.net:[1-9]\d{0,4}$/u;

const validHost = (site: string): boolean => {
  if (TAILNET_DEVICE.test(site)) {
    return true;
  }
  const address = `https://${site}`;
  return (
    hasHostLabels(site) &&
    URL.canParse(address) &&
    !insideHost(new URL(address).hostname)
  );
};

const onSite = (from: GetItRow | undefined): boolean =>
  from?.url?.includes("{site}") === true;

/**
 * The address a person typed. Where the key's page is on it, one pasted from the browser is cut to
 * its host: such a service answers there and nowhere below.
 */
export const siteGiven = (
  from: GetItRow | undefined,
  given: string
): string => {
  const site = given.trim().toLowerCase();
  return onSite(from)
    ? site.replace(/^https?:\/\//u, "").replace(/\/.*$/u, "")
    : site;
};

/** Where the key is made: on the address given for this account, and until there is one, that it is. */
export const keyPageAt = (
  from: GetItRow | undefined,
  given: string
): GetItRow | undefined => {
  if (from?.url === undefined || !onSite(from)) {
    return from;
  }
  const site = siteGiven(from, given);
  return validHost(site)
    ? { ...from, url: from.url.replace("{site}", site) }
    : {
        how: "Give the address first. The link to make the key then appears here.",
      };
};

/**
 * Why what was typed beside a key can be no address, before the key leaves its field: a label may be
 * given alone or as the whole address it stands in, which connect cuts and judges.
 */
export const whyNotBesideKey = (
  { example, kind }: { readonly example?: string; readonly kind?: string },
  given: string
): string | undefined => {
  const typed = given.trim().toLowerCase();
  if (
    kind !== "label" ||
    isLabel(typed) ||
    hasHostLabels(typedAddress(typed)?.hostname ?? "")
  ) {
    return undefined;
  }
  return `Paste the address as your browser shows it, or enter just its first part, such as ${example ?? "your-company"}.`;
};

export const whyNotSite = (
  asks: NonNullable<SuiteRow["asksSite"]>,
  site: string,
  region: string
): { field: "site" | "region"; message: string } | null => {
  if (site === "") {
    return { field: "site", message: `Give ${fieldName(asks.name)}.` };
  }
  if (asks.kind === "label" && !isLabel(site)) {
    return {
      field: "site",
      message: `Enter just the subdomain, such as ${asks.example ?? "your-company"}, without the rest of the address.`,
    };
  }
  // An Identity Center sign-in (a site with a region) takes the access portal's start URL as
  // pasted, and the region from it when the URL names one.
  if (asks.region !== undefined) {
    const portal = portalOf(site);
    // A bare host of another form (an organization's own domain) keeps the host rule.
    if (portal === undefined && !validHost(site.trim().toLowerCase())) {
      return {
        field: "site",
        message: `Paste the access portal's start URL, such as https://${asks.example ?? "example.awsapps.com"}/start.`,
      };
    }
    if (portal?.region !== undefined) {
      return region.trim() === "" ||
        region.trim().toLowerCase() === portal.region
        ? null
        : {
            field: "region",
            message: `This portal's address is in ${portal.region}. Leave the region empty, or give ${portal.region}.`,
          };
    }
  } else if (asks.kind === "host" && !validHost(site)) {
    return {
      field: "site",
      message: `Enter just the host name, such as ${asks.example ?? "git.example.com"}, not a full address, port or IP number.`,
    };
  }
  if (asks.region === undefined || isRegion(region)) {
    return null;
  }
  return {
    field: "region",
    message:
      region === ""
        ? `Give ${fieldName(asks.region)}.`
        : "Enter a region such as us-east-1.",
  };
};
