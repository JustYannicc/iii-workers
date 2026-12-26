import { publicHost } from "./addresses.ts";
import type { Service } from "./contracts.ts";
import { say } from "./said.ts";
import { vendorPage } from "./site-icons.ts";

const hostName =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/u;
const setup =
  /(?:^|[./])(?:api|apis|api-keys|credentials|developers?|oauth|setup|settings|keys)(?:[./]|$)/iu;
const productSite = (site: string) => {
  const [host, prefix, extra] = site.split("/");
  return (
    host !== undefined &&
    host.length <= 253 &&
    hostName.test(host) &&
    publicHost(host) &&
    !host.startsWith("dev.") &&
    !setup.test(site) &&
    extra === undefined &&
    (prefix === undefined || /^[a-z][a-z0-9-]{0,63}$/u.test(prefix))
  );
};

const fixed = (service: Service) =>
  service.site === undefined &&
  service.api.discovered === undefined &&
  service.auth.type !== "amazon_device" &&
  service.auth.type !== "web_session" &&
  !service.api.base_url.includes("{");

const validSites = (sites: readonly string[]) => {
  const seen = new Set(sites);
  return (
    sites.length > 0 &&
    sites.length <= 8 &&
    seen.size === sites.length &&
    sites.every(
      (site) =>
        productSite(site) &&
        (!site.includes("/") || !seen.has(site.split("/")[0] ?? ""))
    )
  );
};

export const whyNotVendor = (service: Service) => {
  if (service.vendor_site !== undefined && !vendorPage(service)) {
    return say("services.unsafe-address");
  }
  return service.vendor_sites !== undefined &&
    (!fixed(service) || !validSites(service.vendor_sites))
    ? say("services.vendor-sites")
    : undefined;
};

// Older descriptions give one icon page. Never infer a product from the
// setup or API address that icon discovery would otherwise fall back to.
export const productHost = (service: Service) => {
  if (!fixed(service)) {
    return {};
  }
  const sites = service.vendor_sites;
  if (sites !== undefined) {
    if (!validSites(sites)) {
      return {};
    }
    if (service.vendor_reads !== undefined) {
      return { vendor_sites: sites, vendor_reads: service.vendor_reads };
    }
    const [first] = sites;
    return sites.length === 1 && first !== undefined && !first.includes("/")
      ? { vendor_host: first }
      : { vendor_sites: sites };
  }
  const page =
    service.vendor_site === undefined ? undefined : vendorPage(service);
  const host = page?.hostname.replace(/\.+$/u, "");
  return host !== undefined &&
    productSite(host) &&
    !setup.test(page?.pathname ?? "")
    ? { vendor_host: host }
    : {};
};
