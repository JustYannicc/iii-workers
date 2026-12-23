import { portalOf } from "../../src/aws-portal.ts";
import {
  insideHost,
  hasHostLabels,
  isLabel,
  isRegion,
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

/** The host in what a person typed or pasted from their browser's address bar. */
export const hostGiven = (given: string): string =>
  given
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//u, "")
    .replace(/\/.*$/u, "");

/** The key's page, on the address given for this account when it is there; none until one is given. */
export const keyPageAt = (
  from: GetItRow | undefined,
  given: string
): GetItRow | undefined => {
  if (from?.url?.includes("{site}") !== true) {
    return from;
  }
  const site = hostGiven(given);
  const { url, ...rest } = from;
  return validHost(site) ? { ...rest, url: url.replace("{site}", site) } : rest;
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
