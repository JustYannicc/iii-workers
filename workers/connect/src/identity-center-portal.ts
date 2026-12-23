// An AWS access portal as a person gives it: the start URL their administrator handed them, in
// any of the forms AWS documents, or just its host. Connect keeps the portal by its host (an
// Identity Center account's site), starts the device sign-in with the start URL in its own form,
// and takes the Region from the URL when the URL carries one. Node-free, for connect's page too.
//
// The forms (AWS IAM Identity Center user guide, "Customizing the AWS access portal URL" and
// "Workforce access through an additional Region"):
// - https://d-xxxxxxxxxx.awsapps.com/start, or a chosen subdomain of awsapps.com: no Region;
// - https://<instance id>.portal.<region>.app.aws, dual-stack: no /start;
// - https://<instance id>.<region>.portal.amazonaws.com, IPv4 only: no /start.
import { hasHostLabels, insideHost } from "./site-rules.ts";

/** An AWS access portal: the host connect keeps, the URL it starts with, its Region if it says. */
export interface Portal {
  readonly host: string;
  readonly region?: string;
  readonly startUrl: string;
}

const REGION = "[a-z]{2}(?:-[a-z]+)+-\\d";
/** The dual-stack and IPv4 regional portals, whose host names their Region. */
const REGIONAL = [
  new RegExp(
    `^[a-z0-9][a-z0-9-]*\\.portal\\.(?<region>${REGION})\\.app\\.aws$`,
    "u"
  ),
  new RegExp(
    `^[a-z0-9][a-z0-9-]*\\.(?<region>${REGION})\\.portal\\.amazonaws\\.com$`,
    "u"
  ),
];
/** The default and chosen-name portals: one name before awsapps.com. */
const AWSAPPS = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.awsapps\.com$/u;
/** Whether a host is one of the portal hosts AWS documents. */
const isPortalHost = (host: string): boolean =>
  AWSAPPS.test(host) || regionOfHost(host) !== undefined;
/** The paths a start URL may end in: none, or AWS's /start. Anything after # is the portal's own. */
const PATHS = new Set(["", "/", "/start", "/start/"]);
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//u;
/** An https address as written: what is between // and the first /, ? or #, and the rest. */
const WRITTEN = /^https:\/\/(?<authority>[^/?#\\]+)(?<rest>.*)$/u;

/** The Region a portal's host names, for the dual-stack and IPv4 regional forms. */
export const regionOfHost = (host: string): string | undefined => {
  for (const form of REGIONAL) {
    const region = form.exec(host)?.groups?.region;
    if (region !== undefined) {
      return region;
    }
  }
  return undefined;
};

/** The URL a device sign-in starts with for a portal kept by its host. */
export const startUrlOf = (host: string): string =>
  regionOfHost(host) === undefined
    ? `https://${host}/start`
    : `https://${host}`;

/**
 * A portal as given: a start URL in any of AWS's forms or its host, case and surrounding spaces
 * aside. None for anything else: not https, a user, any port (443 written out too), a query,
 * another path, or a host that is not one of AWS's portal hosts. (A bare host of another form,
 * such as an organization's own domain, is left to the site rules, as before.)
 */
export const portalOf = (given: string): Portal | undefined => {
  const typed = given.trim().toLowerCase();
  if (typed === "") {
    return undefined;
  }
  const address = SCHEME.test(typed) ? typed : `https://${typed}`;
  // Judged as written, before the URL parser tidies it: it would drop a written `:443`, take
  // three slashes after the scheme as two, and fold `/other/../start` into `/start`.
  const written = WRITTEN.exec(address)?.groups;
  const authority = written?.authority ?? "";
  const path = (written?.rest ?? "").split("#", 1)[0] ?? "";
  if (
    written === undefined ||
    authority.includes(":") ||
    authority.includes("@") ||
    !PATHS.has(path) ||
    !URL.canParse(address)
  ) {
    return undefined;
  }
  const host = new URL(address).hostname;
  // The host as written must be the host parsed: no escapes, no trailing dot, no other spelling.
  if (
    host !== authority ||
    !hasHostLabels(host) ||
    insideHost(host) ||
    !isPortalHost(host)
  ) {
    return undefined;
  }
  const region = regionOfHost(host);
  const startUrl = startUrlOf(host);
  return region === undefined ? { host, startUrl } : { host, region, startUrl };
};
