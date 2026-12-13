// The rest of Zendesk's Support API v2, for what no typed function covers. Reading and writing are
// two functions so that rules can let an agent read freely and hold every write for approval.
// Neither carries a credential: paths of Zendesk's own credentials refuse, so does a write whose
// body holds one, and connect blanks credentials in every answer (see service.ts).
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { apiRead, apiWrite } from "./contracts.ts";
import { NotOffered } from "./not-offered.ts";
import { service } from "./service.ts";

// Path segments of Zendesk's own credentials; each has typed functions that never return one.
const CREDENTIAL_PATHS = new Set(["api_tokens", "oauth", "signing_secret"]);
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
      .map((segment) => segment.replace(/\.json$/u, ""))
  );

const touches = (path: string, names: ReadonlySet<string>) =>
  [...segmentsOf(path)].some((segment) => names.has(segment));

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

export const apiReadLive = implement(apiRead, ({ account, path, query }) =>
  Effect.gen(function* apiReadHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { method: "GET", path } });
    if (touches(path, CREDENTIAL_PATHS)) {
      return yield* refuse(
        "reading Zendesk's own credentials",
        OWN_CREDENTIALS
      );
    }
    const body = yield* service.send({
      account,
      method: "GET",
      ...asRaw(path),
      query,
    });
    return { body: body ?? null };
  })
);

export const apiWriteLive = implement(apiWrite, (input) =>
  Effect.gen(function* apiWriteHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { method: input.method, path: input.path } });
    if (touches(input.path, CREDENTIAL_PATHS)) {
      return yield* refuse(
        "changing Zendesk's own credentials",
        OWN_CREDENTIALS
      );
    }
    if (touches(input.path, PASSWORD_PATHS) || carriesCredential(input.body)) {
      return yield* refuse("sending a credential to Zendesk", BY_REFERENCE);
    }
    const body = yield* service.send({
      account: input.account,
      body: input.body,
      method: input.method,
      ...asRaw(input.path),
      query: input.query,
    });
    return { body: body ?? null };
  })
);
