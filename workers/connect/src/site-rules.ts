const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const PRIVATE = /^(?:localhost|.+\.local|.+\.internal|.+\.localhost)$/u;
const NUMERIC = /^[0-9.]+$|:/u;
const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/u;

export const isRegion = (value: string): boolean => REGION.test(value);

export const isLabel = (value: string): boolean => LABEL.test(value);

export const hasHostLabels = (site: string): boolean =>
  site.length <= 253 && site.includes(".") && site.split(".").every(isLabel);

export const insideHost = (hostname: string): boolean =>
  NUMERIC.test(hostname) ||
  hostname.startsWith("[") ||
  PRIVATE.test(hostname) ||
  !hostname.includes(".");
