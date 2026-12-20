// Origins beside a service's API that hand out the bytes of a file the API names (api.media_origins).
// Google Photos' Picker hands a picked item's bytes at a baseUrl on lh3.googleusercontent.com and
// wants the account's bearer token there. Each is an exact origin the description declares, held to
// the address rules base_url is held to (services.ts, declared-entries.ts). A request names one of
// them and a path, never a URL, and is a GET for bytes with nothing else to send: no body, query or
// input, and no redirect followed.
import { isIP } from "node:net";

import { Struct } from "effect";

import { isNearName } from "./addresses.ts";
import type { request, Service } from "./contracts.ts";
import { nameOf, say } from "./said.ts";
import type { Said } from "./said.ts";

/** The most origins a description may list. */
export const MOST_MEDIA_ORIGINS = 4;

/** A host name as an origin writes it: two or more lowercase labels of letters, digits and dashes. */
const HOST =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

/** An exact HTTPS origin with a DNS name outside the local namespaces Connect reserves. */
const isMediaOrigin = (origin: string): boolean => {
  const url = URL.parse(origin);
  return (
    url !== null &&
    url.origin === origin &&
    url.protocol === "https:" &&
    url.port === "" &&
    HOST.test(url.hostname) &&
    isIP(url.hostname) === 0 &&
    !isNearName(url.hostname)
  );
};

/** Check the declared address again when using a stored service. */
export const allowsMediaOrigin = (service: Service, origin: string): boolean =>
  (service.api.media_origins ?? []).includes(origin) && isMediaOrigin(origin);

/**
 * Why a description's media origins cannot be taken: only an OAuth sign-in's token goes there, not
 * beside discovered origins, at most MOST_MEDIA_ORIGINS, each an exact origin listed once, and
 * none base_url's own, where requests go already.
 */
export const whyNotMediaOrigins = ({
  api,
  auth,
}: Service): Said | undefined => {
  const origins = api.media_origins ?? [];
  if (origins.length === 0) {
    return undefined;
  }
  if (auth.type !== "oauth2") {
    return say("media.oauth-only");
  }
  if (api.discovered !== undefined) {
    return say("media.not-with-discovered");
  }
  if (origins.length > MOST_MEDIA_ORIGINS) {
    return say("media.most", {
      count: origins.length,
      count2: MOST_MEDIA_ORIGINS,
    });
  }
  if (!origins.every(isMediaOrigin)) {
    return say("media.not-an-origin");
  }
  if (new Set(origins).size !== origins.length) {
    return say("media.twice");
  }
  const own = URL.canParse(api.base_url)
    ? new URL(api.base_url).origin
    : undefined;
  return origins.some((origin) => origin === own)
    ? say("media.is-base-url")
    : undefined;
};

/**
 * Why a request to a media origin cannot be sent as it asks, if it cannot: it goes through
 * connect::request to an origin the description lists, as a GET for bytes, its path a template with
 * params, and carries nothing else to send and goes nowhere else. The origin is the caller's until it
 * matches, so it is not repeated.
 */
export const whyNotMedia = (
  service: Service,
  input: typeof request.input.Type,
  secret: boolean
): Said | undefined => {
  const { media } = input;
  if (media === undefined) {
    return undefined;
  }
  const named = { service: nameOf(service) };
  if (secret) {
    return say("media.plain-door", named);
  }
  if (!allowsMediaOrigin(service, media.origin)) {
    return say("media.no-such-origin", named);
  }
  if (input.method !== "GET" || input.answer !== "base64") {
    return say("media.get-bytes", named);
  }
  if (
    input.body !== undefined ||
    input.body_base64 !== undefined ||
    input.content_type !== undefined ||
    input.query !== undefined
  ) {
    return say("media.nothing-sent", named);
  }
  if (
    input.target !== undefined ||
    input.site !== undefined ||
    input.sign !== undefined
  ) {
    return say("media.one-place", named);
  }
  // A template with at least one placeholder, so the span and the wide event name the template
  // and never the item's own path.
  return input.params === undefined || !input.path.includes("{")
    ? say("media.template", named)
    : undefined;
};

/**
 * The description as a request to one of its media origins is sent with: the origin in place of
 * base_url, and without the headers the description sends to its API, so the token, an Accept for
 * any type and the request's own protocol headers are all that go.
 */
export const atMediaOrigin = (service: Service, origin: string): Service => ({
  ...service,
  api: {
    ...Struct.omit(service.api, ["headers"]),
    base_url: origin,
    // Bytes of any type, not the API's JSON.
    headers: { accept: "*/*" },
  },
});
