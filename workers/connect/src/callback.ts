import { Option } from "effect";

/** The exact address sent at registration, authorization and token exchange. */
export const callbackUri = (base: string) => `${base}/connect/callback`;

/** The address a callback is under: callbackUri the other way round. */
export const baseOf = (address: string) =>
  address.slice(0, address.length - callbackUri("").length);

/** The callback naming only an attempt: where a tab goes back to once its sign-in ended. */
export const attemptUri = (base: string, attempt: string) =>
  `${callbackUri(base)}?attempt=${encodeURIComponent(attempt)}`;

/** On refusal keep only the code and what oauth4webapi validates before it (issuer, state
 * and whether the response is signed). Never read the provider's error description. */
export const callbackParams = (params: Readonly<Record<string, string>>) => {
  if (params.error === undefined) {
    return new URLSearchParams(params);
  }
  const answer = new URLSearchParams({ error: params.error });
  for (const key of ["state", "iss", "response"]) {
    const value = params[key];
    if (value !== undefined) {
      answer.set(key, value);
    }
  }
  return answer;
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** A configured public address for a sign-in, with no fallback to the local http worker. */
export const configuredBase = (
  configured: string,
  signInHereLoopback: boolean
) => {
  const given = configured.trim().replace(/\/+$/u, "");
  // Judged on the text as written: an empty query or fragment (a trailing `?`) parses to
  // none, yet would put connect's path after it.
  if (given.includes("?") || given.includes("#") || !URL.canParse(given)) {
    return Option.none<string>();
  }
  const url = new URL(given);
  // connect's pages answer under /connect/ on the hub's root: a public_url with a path of its own
  // would send the service back somewhere connect does not answer.
  const plain =
    url.username === "" &&
    url.password === "" &&
    url.pathname === "/" &&
    url.search === "" &&
    url.hash === "";
  const https = url.protocol === "https:";
  const loopback =
    signInHereLoopback &&
    url.protocol === "http:" &&
    LOOPBACK_HOSTS.has(url.hostname);
  return plain && (https || loopback)
    ? Option.some(given)
    : Option.none<string>();
};
