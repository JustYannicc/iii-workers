// A token the site's pages put into the body of their JSON calls instead of a header (`in_body` in
// the description), such as a GraphQL variable. web-sessions sets it at the moment of the call; a
// caller never does, and a body with no place for it is refused before anything is sent.
import { Effect } from "effect";
import type { Schema } from "effect";

import { apiOf } from "./auth.ts";
import { NotAllowed } from "./contracts.ts";
import type { Site } from "./contracts.ts";

type Body = Schema.Json | undefined;

const isObject = (value: Body): value is Schema.JsonObject =>
  value !== undefined &&
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value);

/** Why a body cannot take a token at `field`; undefined when it can. */
const refusal = (body: Body, field: string): string | undefined => {
  const keys = field.split(".");
  let current = body;
  for (const [i, key] of keys.entries()) {
    if (!isObject(current)) {
      const at = i === 0 ? "the body" : keys.slice(0, i).join(".");
      return `${at} must be an object: the site's pages send a token in its ${field}`;
    }
    if (!Object.hasOwn(current, key)) {
      return undefined;
    }
    current = current[key];
  }
  return `${field}: set by the site's description, not by the caller`;
};

/** NotAllowed when a call to `url` with this body has no place for a token, or brings its own. */
export const takesTokens = (site: Site, url: URL, body: Body) => {
  const reason = (apiOf(site, url.origin)?.auth ?? [])
    .flatMap((auth) =>
      "token" in auth && auth.in_body !== undefined ? [auth.in_body] : []
    )
    .map((field) => refusal(body, field))
    .find((found) => found !== undefined);
  return reason === undefined
    ? Effect.void
    : Effect.fail(new NotAllowed({ reason, site: site.id }));
};

const put = (
  body: Body,
  [key = "", ...deeper]: readonly string[],
  value: string
): Schema.JsonObject => {
  const fields = new Map(isObject(body) ? Object.entries(body) : []);
  const inner =
    deeper.length === 0 ? value : put(fields.get(key), deeper, value);
  return Object.fromEntries(fields.set(key, inner));
};

/** The body as it is sent: with each token at its dotted field. */
export const withTokens = (
  body: Body,
  tokens: Readonly<Record<string, string>>
): Body => {
  let sent = body;
  for (const [field, value] of Object.entries(tokens)) {
    sent = put(sent, field.split("."), value);
  }
  return sent;
};
