// The rest of Zendesk's Support API v2, for what no typed function covers. Reading and writing are
// two functions so that rules can let an agent read freely and hold every write for approval.
// Neither carries a credential: paths of Zendesk's own credentials refuse, so does a write whose
// body holds one, and connect blanks credentials in every answer (see service.ts).
import type { RedirectedTo } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { apiRead, apiWrite } from "./contracts.ts";
import { NotOffered } from "./not-offered.ts";
import { service } from "./service.ts";

// Path segments of Zendesk's own credentials; each has typed functions that never return one.
const CREDENTIAL_PATHS = new Set(["api_tokens", "oauth", "signing_secret"]);
// Help Center's signed token, which says who the person is.
const IDENTITY_TOKEN =
  /\/help_center[./](?:.*\/)?integration(?:\.[^/]*)?\/token(?:[./]|$)/iu;
/** Where a file is uploaded, and added to an upload by its own token. */
const UPLOADS = /^\/api\/v2\/uploads(?:[./]|$)/iu;
// Writing to a password path sets a password: it would have to carry one.
const PASSWORD_PATHS = new Set(["password"]);
// Fields that are a credential wherever a request body holds them.
const CREDENTIAL_FIELDS = new Set([
  "access_token",
  "api_token",
  "client_secret",
  "password",
  "private_key",
  "refresh_token",
  "secret",
  "shared_secret",
  "signing_secret",
  "token",
]);

const segmentsOf = (path: string) =>
  new Set(
    path
      .toLowerCase()
      .split("/")
      .map((segment) => segment.replace(/\..*$/u, ""))
  );

const touches = (path: string, names: ReadonlySet<string>) =>
  [...segmentsOf(path)].some((segment) => names.has(segment));

/** Whether a path is one of Zendesk's own credentials. */
const isOwnCredential = (path: string) =>
  touches(path, CREDENTIAL_PATHS) || IDENTITY_TOKEN.test(path);

/**
 * Whether a query's name fills a credential field of a body, such as user[password] or
 * webhook[authentication][data][value]. An upload's own token, which adds a file to it, is none.
 */
const namesCredential = (path: string, name: string) => {
  const parts = name.toLowerCase().split(/[[\]]+/u);
  return (
    (parts.some((part) => CREDENTIAL_FIELDS.has(part)) ||
      parts.some(
        (part, at) => part === "authentication" && parts[at + 1] === "data"
      )) &&
    !(name === "token" && UPLOADS.test(path))
  );
};

/** Whether a request body holds a credential: a credential field, or a webhook's authentication. */
const carriesCredential = (body: unknown): boolean => {
  if (Array.isArray(body)) {
    return body.some(carriesCredential);
  }
  if (typeof body !== "object" || body === null) {
    return false;
  }
  return Object.entries(body).some(
    ([key, value]) =>
      CREDENTIAL_FIELDS.has(key.toLowerCase()) ||
      (key === "authentication" &&
        typeof value === "object" &&
        value !== null &&
        "data" in value) ||
      carriesCredential(value)
  );
};

const OWN_CREDENTIALS =
  "zendesk::api-tokens::*, zendesk::oauth-clients::*, zendesk::oauth-tokens::* and zendesk::webhooks::signing-secret, which never return one";
const BY_REFERENCE =
  "a credential reaches Zendesk only by secret:// reference, read into the request by connect itself, which connect does not do yet; a password goes through zendesk::me::password::change";

const refuse = (capability: string, route: string) =>
  Effect.gen(function* refuseIt() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { not_offered: capability } });
    return yield* new NotOffered({ capability, route, why: "needs_connect" });
  });

const API = "/api/v2/";

/**
 * A path the caller gave whole as `{+raw}` after the API's prefix: connect puts it in byte for byte
 * and records it as `<raw path>`. The contract lets through only paths under it.
 */
const asRaw = (path: string) => ({
  params: { raw: path.slice(API.length) },
  path: `${API}{+raw}`,
});

const isApiPath = Schema.is(apiRead.input);

/** A redirect within Zendesk is followed only where the caller could have gone. */
const held = ({ path }: RedirectedTo) =>
  isApiPath({ path }) && !isOwnCredential(path) ? asRaw(path) : undefined;

export const apiReadLive = implement(apiRead, ({ account, path, query }) =>
  Effect.gen(function* apiReadHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { method: "GET", path } });
    if (isOwnCredential(path)) {
      return yield* refuse(
        "reading Zendesk's own credentials",
        OWN_CREDENTIALS
      );
    }
    const body = yield* service.sendHeld(
      { account, method: "GET", ...asRaw(path), query },
      held
    );
    return { body: body ?? null };
  })
);

export const apiWriteLive = implement(apiWrite, (input) =>
  Effect.gen(function* apiWriteHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { method: input.method, path: input.path } });
    if (isOwnCredential(input.path)) {
      return yield* refuse(
        "changing Zendesk's own credentials",
        OWN_CREDENTIALS
      );
    }
    const named = Object.keys(input.query ?? {}).some((name) =>
      namesCredential(input.path, name)
    );
    if (
      named ||
      touches(input.path, PASSWORD_PATHS) ||
      carriesCredential(input.body)
    ) {
      return yield* refuse("sending a credential to Zendesk", BY_REFERENCE);
    }
    const body = yield* service.sendHeld(
      {
        account: input.account,
        body: input.body,
        method: input.method,
        ...asRaw(input.path),
        query: input.query,
      },
      held
    );
    return { body: body ?? null };
  })
);
