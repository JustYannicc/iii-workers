const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const PRIVATE = /^(?:localhost|.+\.local|.+\.internal|.+\.localhost)$/u;
const NUMERIC = /^[0-9.]+$|:/u;
const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/u;

export const isRegion = (value: string): boolean => REGION.test(value);

export const isLabel = (value: string): boolean => LABEL.test(value);

export const hasHostLabels = (site: string): boolean =>
  site.length <= 253 && site.includes(".") && site.split(".").every(isLabel);

/** What a person typed, read as an address, its scheme given or not; none when it can be no address. */
export const typedAddress = (typed: string): URL | undefined => {
  const address = /^https?:\/\//u.test(typed) ? typed : `https://${typed}`;
  return URL.canParse(address) ? new URL(address) : undefined;
};

export const insideHost = (hostname: string): boolean =>
  NUMERIC.test(hostname) ||
  hostname.startsWith("[") ||
  PRIVATE.test(hostname) ||
  !hostname.includes(".");
