// Where connect may send a credential: HTTPS, or plain HTTP to this machine itself, which is what
// tests do. oauth4webapi refuses plain HTTP everywhere else as well.

/** Plain HTTP to this machine itself, the one place it is allowed. */
export const isLoopbackHttp = (address: string): boolean => {
  const { hostname, protocol } = new URL(address);
  return (
    protocol === "http:" &&
    (hostname === "127.0.0.1" || hostname === "localhost")
  );
};

/** An address a token, a key or a client secret may travel to. */
export const safeAddress = (address: string): boolean =>
  URL.canParse(address) &&
  (new URL(address).protocol === "https:" || isLoopbackHttp(address));

/** AWS's region names, checked before one goes into a host name. */
const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/u;
export const isRegion = (value: string): boolean => REGION.test(value);

/** Names that only reach this machine, a home network or a tailnet. */
const NEAR_NAMES =
  /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa|ts\.net)$/iu;

/** Whether a host name is one kept for near hosts: this machine, a home network or a tailnet. */
export const isNearName = (hostname: string): boolean =>
  NEAR_NAMES.test(hostname);
