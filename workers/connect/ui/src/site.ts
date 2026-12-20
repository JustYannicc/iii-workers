import {
  insideHost,
  hasHostLabels,
  isLabel,
  isRegion,
} from "../../src/site-rules.ts";
import type { SuiteRow } from "./suites.ts";

const DETERMINER = /^(?:your|the) /iu;

export const fieldName = (name: string): string =>
  DETERMINER.test(name)
    ? name.charAt(0).toLowerCase() + name.slice(1)
    : `the ${name}`;

const validHost = (site: string): boolean => {
  const address = `https://${site}`;
  return (
    hasHostLabels(site) &&
    URL.canParse(address) &&
    !insideHost(new URL(address).hostname)
  );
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
  if (asks.kind === "host" && !validHost(site)) {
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
