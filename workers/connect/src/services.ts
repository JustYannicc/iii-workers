// Services and the OAuth apps they sign in with: a service worker registers its description, and
// whoever runs the engine gives connect an app for a suite that cannot register one itself.
import { isIP } from "node:net";

import { Effect, Option, Redacted } from "effect";
import { CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import {
  accountsOf,
  findSuite,
  membersOf,
  onOf,
  publicUrl,
  services,
  signsInAt,
  signInUrl,
  suiteName,
  suiteOf,
  suitesOf,
  takesOf,
} from "./accounts.ts";
import { isNearName, safeAddress } from "./addresses.ts";
import { whyNotAmazon } from "./amazon-sites.ts";
import { keepClientSecret } from "./client-secrets.ts";
import { whyNotConnecting } from "./connecting.ts";
import {
  isOAuth,
  listClients,
  listServices,
  registerService,
  ServiceRejected,
  keepClientSecretFn,
  setClient,
  MOST_KEY_FIELDS,
} from "./contracts.ts";
import type { KeyField, Service } from "./contracts.ts";
import { classOf, groupsIn } from "./discovered-bounds.ts";
import { whyNotInputs } from "./inputs.ts";
import { whyNotKept } from "./kept-declared.ts";
import { keptIn, keptName, removeKept } from "./kept-client-secrets.ts";
import { bindClientSecret } from "./key-bindings-store.ts";
import { savedKeyName, savedKeyUsable } from "./key-bindings.ts";
import { operatorClients, operatorSet } from "./oauth.ts";
import type { OperatorClient } from "./oauth.ts";
import { Operator } from "./operator.ts";
import type { Read } from "./records.ts";
import { whyNotHeaderLists } from "./request-headers.ts";
import { SelfFetch } from "./self-fetch.ts";
import {
  claim,
  liveServices,
  ownerOf,
  PinnedOwners,
  servesSite,
} from "./service-owners.ts";
import { whyNotSigned } from "./signed.ts";
import { atSite, isSite, sampleRegion, whyNotSite, placeOf } from "./sites.ts";
import { keyName, TokenStore } from "./token-store.ts";
import { isWebSession } from "./web-accounts.ts";

// What connect itself puts on the consent address, or what would move the answer away from
// its callback.
const RESERVED = new Set([
  "client_id",
  "code_challenge",
  "code_challenge_method",
  "redirect_uri",
  "request",
  "request_uri",
  "response_mode",
  "response_type",
  "scope",
  "state",
]);

// Headers a key or a fixed header may not be put in: they belong to the request itself, or carry
// the credential connect adds.
const HEADER = /^[A-Za-z0-9-]{1,64}$/u;
const FORBIDDEN_HEADERS = new Set([
  "content-length",
  "content-type",
  "cookie",
  "host",
  "transfer-encoding",
]);

/** A header name that is not one, or that belongs to the request itself. */
const badHeader = (name: string) =>
  !HEADER.test(name) || FORBIDDEN_HEADERS.has(name.toLowerCase());

/** Why a service's way of saying who is signed in cannot be taken, if it cannot. */
const whyNotIdentity = ({ api, identity }: Service): string | undefined => {
  if (identity === undefined) {
    return undefined;
  }
  if ((identity.path === undefined) === (identity.url === undefined)) {
    return "identity needs either path or url";
  }
  if (identity.path !== undefined && !identity.path.startsWith("/")) {
    return `identity.path must be a path under ${api.base_url}`;
  }
  return identity.url !== undefined && !safeAddress(identity.url)
    ? `${identity.url} is not an HTTPS address`
    : undefined;
};

/** Why a key's placement cannot be taken, if it cannot. */
const whyNotKey = (auth: Extract<Service["auth"], { type: "api_key" }>) => {
  if (auth.in === "basic") {
    return auth.name === undefined
      ? undefined
      : "a key sent as basic auth goes in Authorization; leave name out";
  }
  if (auth.name === undefined) {
    return `a key in the ${auth.in} needs the name it goes under`;
  }
  return auth.in === "header" && badHeader(auth.name)
    ? `${auth.name} cannot carry a key`
    : undefined;
};

/** Why the headers a service sends with every request cannot be taken, if they cannot. */
const whyNotHeaders = ({ api, auth }: Service): string | undefined => {
  const carriesCredential = (name: string) =>
    badHeader(name) ||
    name.toLowerCase() === "authorization" ||
    (auth.type === "api_key" &&
      auth.in === "header" &&
      name.toLowerCase() === auth.name?.toLowerCase()) ||
    (auth.type === "pin" && name.toLowerCase() === auth.name.toLowerCase()) ||
    (auth.type === "amazon_device" &&
      name.toLowerCase() === auth.header.toLowerCase());
  const header = Object.keys(api.headers ?? {}).find(carriesCredential);
  if (header !== undefined) {
    return `api.headers may not set ${header}`;
  }
  const clientIdHeader = api.client_id_header;
  if (clientIdHeader === undefined) {
    return undefined;
  }
  if (carriesCredential(clientIdHeader)) {
    return `api.client_id_header may not be ${clientIdHeader}`;
  }
  return auth.type === "oauth2"
    ? undefined
    : "api.client_id_header is for a service people sign in to with an OAuth app";
};

/** Why a credential cannot be delivered to a stock worker as described, if it cannot. */
const whyNotDelivery = ({ auth, deliver }: Service): string | undefined => {
  if (deliver === undefined) {
    return undefined;
  }
  if (keyName(`secret://${deliver.secret}`) === undefined) {
    return `deliver.secret ${deliver.secret} is where connect keeps a sign-in`;
  }
  if (deliver.secret.includes("{ACCOUNT}") && deliver.account !== undefined) {
    return "deliver.secret with {ACCOUNT} delivers every account; it takes no deliver.account";
  }
  if (auth.type === "web_session") {
    return "a site's session stays in web-sessions; nothing is delivered";
  }
  return auth.type === "mcp"
    ? "an MCP server keeps its own session in mcp-client; nothing is delivered"
    : undefined;
};

/** Every address a description names, each of which must be https. */
const addressesOf = ({ api, auth }: Service): readonly string[] =>
  [
    api.base_url,
    ...(auth.type === "oauth2"
      ? [
          auth.issuer,
          auth.authorization_endpoint,
          auth.token_endpoint,
          auth.registration_endpoint,
        ]
      : []),
    ...(auth.type === "client_credentials" ? [auth.token_endpoint] : []),
    ...(auth.type === "mcp" ? (auth.sign_in_origins ?? []) : []),
  ].filter((address) => address !== undefined);

/** Why an MCP server's declared sign-in origins cannot be taken: each must be a bare origin. */
const whyNotSignInOrigins = (auth: Service["auth"]): string | undefined => {
  if (auth.type !== "mcp") {
    return undefined;
  }
  const notOrigin = (auth.sign_in_origins ?? []).find(
    (origin) => !URL.canParse(origin) || new URL(origin).origin !== origin
  );
  return notOrigin === undefined
    ? undefined
    : `sign_in_origins takes origins only (scheme and host), not ${notOrigin}`;
};

/**
 * Why an Identity Center description cannot be taken: one sign-in per access portal, named by
 * it, at an address each account gives, in a suite of its own, delivered to no stock worker.
 */
const whyNotCenter = (service: Service): string | undefined => {
  if (service.auth.type !== "aws_identity_center") {
    return undefined;
  }
  if (service.site?.kind !== "host") {
    return "an Identity Center sign-in asks for the access portal's host: site.kind host";
  }
  if (service.identity !== undefined) {
    return "an Identity Center sign-in is named by its access portal; it takes no identity";
  }
  if (service.suite !== undefined || service.deliver !== undefined) {
    return "an Identity Center sign-in is a suite of its own and is delivered to no worker";
  }
  return undefined;
};

/** Whether a pattern offers alternatives: a `|` that is not escaped and not in a character class. */
const alternates = (pattern: string): boolean => {
  let inClass = false;
  for (let at = 0; at < pattern.length; at += 1) {
    const char = pattern[at];
    if (char === "\\") {
      at += 1;
    } else if (inClass) {
      inClass = char !== "]";
    } else if (char === "[") {
      inClass = true;
    } else if (char === "|") {
      return true;
    }
  }
  return false;
};

/** What follows a host pattern's last group: a literal domain of two labels or more, then $. */
const FIXED_DOMAIN = /^(?:\\\.[a-z0-9-]+){2,}\$$/iu;

/**
 * Why a discovered-origins declaration cannot be taken: its list is read from the service's own
 * origin, its host pattern compiles and has the groups it names, and only a kind of sign-in that
 * sends a token per request may use it.
 */
const whyNotDiscovered = ({ api, auth }: Service): string | undefined => {
  const { discovered } = api;
  if (discovered === undefined) {
    return undefined;
  }
  if (
    auth.type !== "api_key" &&
    auth.type !== "oauth2" &&
    auth.type !== "pin"
  ) {
    return "api.discovered is for a service whose account sends a token with each request";
  }
  if (
    !discovered.from.path.startsWith("/") ||
    discovered.from.path.startsWith("//")
  ) {
    return "api.discovered.from.path is a path under api.base_url, such as /api/v2/resources";
  }
  const { address_group: address, host, same_group: same } = discovered.bounds;
  const groups = groupsIn(host);
  if (groups === undefined) {
    return "api.discovered.bounds.host is not a regular expression";
  }
  if (!host.startsWith("^") || !host.endsWith("$")) {
    return "api.discovered.bounds.host matches a whole host: it starts with ^ and ends with $";
  }
  // After the last group only a fixed domain of two labels or more: no pattern can reach any
  // host it likes.
  if (alternates(host)) {
    return "api.discovered.bounds.host has no alternation (|) outside a character class: every address matches one fixed shape";
  }
  if (!FIXED_DOMAIN.test(host.slice(host.lastIndexOf(")") + 1))) {
    return "api.discovered.bounds.host ends in a fixed domain after its last group, such as \\.plex\\.direct$";
  }
  if (same > groups || address > groups || same === address) {
    return `api.discovered.bounds names groups ${same} and ${address}; host has ${groups}, and the two differ`;
  }
  return whyNotKept(api);
};

/** Whether a host is one on the internet: a public address, or a name not kept for near hosts. */
const publicHost = (hostname: string): boolean => {
  const bare = hostname.replace(/^\[(?<inside>.*)\]$/u, "$<inside>");
  if (isIP(bare) !== 0) {
    return classOf(bare) === "public";
  }
  return !isNearName(bare) && bare.includes(".");
};

/**
 * Why a sign-in by code cannot be taken: the person confirms the code at an https address that
 * shows it, connect asks for the token at a path that names the code's id, its three headers are
 * distinct, it says whose the account is, and it has no site of its own and is delivered nowhere.
 */
const whyNotPin = (service: Service): string | undefined => {
  const { auth } = service;
  if (auth.type !== "pin") {
    return undefined;
  }
  const sample = auth.link.replaceAll(
    /\{(?<name>code|client|product|return)\}/gu,
    "x"
  );
  if (
    !auth.link.includes("{code}") ||
    !safeAddress(sample) ||
    !sample.startsWith("https:")
  ) {
    return "auth.link is an https address that holds {code}";
  }
  if (
    auth.origin !== undefined &&
    (!URL.canParse(auth.origin) ||
      new URL(auth.origin).origin !== auth.origin ||
      !auth.origin.startsWith("https:"))
  ) {
    return "auth.origin is an https origin (scheme and host), such as https://plex.tv";
  }
  if (auth.origin !== undefined && !publicHost(new URL(auth.origin).hostname)) {
    return "auth.origin is a public host: not this machine, a home network or a tailnet";
  }
  if (!auth.start.path.startsWith("/") || !auth.poll.path.startsWith("/")) {
    return "auth.start.path and auth.poll.path are paths under api.base_url";
  }
  if (!auth.poll.path.includes("{id}")) {
    return "auth.poll.path holds {id}, the code's id";
  }
  const headers = [auth.name, auth.client_header, auth.product_header].map(
    (name) => name.toLowerCase()
  );
  if (
    new Set(headers).size !== headers.length ||
    headers.some((name) => name === "" || name === "authorization")
  ) {
    return "auth.name, auth.client_header and auth.product_header are three different headers, none of them Authorization";
  }
  if (auth.product.trim() === "") {
    return "auth.product names this connect to the service";
  }
  if (service.identity === undefined) {
    return "a sign-in by code needs identity, to tell whose account it is";
  }
  return service.site === undefined && service.deliver === undefined
    ? undefined
    : "a sign-in by code has no site of its own and is delivered to no worker";
};

/** Why a service's discovered origins, its sign-in by code or its inputs cannot be taken, if one cannot. */
const whyNotDiscoveredPinOrInputs = (service: Service): string | undefined =>
  whyNotDiscovered(service) ?? whyNotPin(service) ?? whyNotInputs(service);

/** Why a sign-in as a device (Identity Center's, or an Amazon device's) cannot be taken. */
const whyNotDevice = (service: Service): string | undefined =>
  whyNotCenter(service) ?? whyNotAmazon(service);

/** What the page asks a person for, for a service whose requests may carry their inputs. */
const inputsOf = ({ api }: Service) =>
  api.inputs === undefined || api.inputs.length === 0
    ? {}
    : {
        inputs: api.inputs.map(({ kind, label, name, once }) =>
          once === true ? { kind, label, name, once } : { kind, label, name }
        ),
      };

/** Field names that read as a credential. */
const SECRET_LIKE =
  /password|passwd|token|secret|credential|(?:^|[-_])(?:key|pin)(?:[-_]|$)/iu;

/** Why a key service's plain fields, or what it tells a person about connecting, cannot be taken. */
const whyNotKeyFieldsOrConnecting = (service: Service): string | undefined =>
  whyNotKeyFields(service) ?? whyNotConnecting(service);

/** Why a key service's plain fields cannot be taken, if they cannot. */
const whyNotKeyFields = ({ auth }: Service): string | undefined => {
  if (auth.type !== "api_key" || auth.fields === undefined) {
    return undefined;
  }
  if (auth.fields.length > MOST_KEY_FIELDS) {
    return `auth.fields names ${auth.fields.length} fields; at most ${MOST_KEY_FIELDS}`;
  }
  const names = auth.fields.map(({ name }) => name);
  // A plain field is shown and kept as it is typed: a secret goes in the key, never beside it.
  const secretLike = names.find((name) => SECRET_LIKE.test(name));
  if (secretLike !== undefined) {
    return `auth.fields names ${secretLike}, which reads as a secret; a plain field is never one, and the secret is the key`;
  }
  const twice = names.find((name, at) => names.indexOf(name) !== at);
  return twice === undefined ? undefined : `auth.fields names ${twice} twice`;
};

/** What the page asks beside a key, and who reads the key when its own worker does. */
/** What the services list shows of a key service's key: the fields beside it, and who reads it. */
interface KeyShown {
  fields?: readonly KeyField[];
  read_by_owner?: string;
}

/** For an Amazon device sign-in: whose account the page's button signs in with. */
const signInWithOf = (service: Service): { readonly sign_in_with?: string } =>
  service.auth.type === "amazon_device" ? { sign_in_with: "Amazon" } : {};

const keyOf = (service: Service, owner: string | undefined) => {
  const { auth } = service;
  const shown: KeyShown = {};
  if (auth.type !== "api_key") {
    return shown;
  }
  if (auth.fields !== undefined) {
    shown.fields = auth.fields;
  }
  if (auth.read_by === "owner" && owner !== undefined) {
    shown.read_by_owner = owner;
  }
  return shown;
};

/** Why a service's description cannot be taken, if it cannot. */
export const whyNot = (given: Service): string | undefined => {
  const badSite = whyNotSite(given);
  if (badSite !== undefined) {
    return badSite;
  }
  // Addresses are checked as an account would have them.
  const service = atSite(given, given.site?.example, sampleRegion(given));
  const { auth, identity } = service;
  const unsafe = addressesOf(service).find((address) => !safeAddress(address));
  const badOrigin = whyNotSignInOrigins(auth);
  if (badOrigin !== undefined) {
    return badOrigin;
  }
  if (unsafe !== undefined) {
    return `${unsafe} is not an HTTPS address`;
  }
  const badHeaders =
    whyNotHeaders(service) ??
    whyNotHeaderLists(service) ??
    whyNotSigned(service) ??
    whyNotDevice(service) ??
    whyNotDiscoveredPinOrInputs(service) ??
    whyNotKeyFieldsOrConnecting(service);
  if (badHeaders !== undefined) {
    return badHeaders;
  }
  const badDelivery = whyNotDelivery(given);
  if (badDelivery !== undefined) {
    return badDelivery;
  }
  // A site's id is its worker's name in web-sessions, and its suite here is that same id: no
  // other worker's service can take a site's suite first.
  if (
    auth.type === "web_session" &&
    (given.suite?.id ?? given.id) !== auth.site
  ) {
    return `a service of the site ${auth.site} is ${auth.site}, or in suite ${auth.site}`;
  }
  const badIdentity = whyNotIdentity(service);
  if (badIdentity !== undefined) {
    return badIdentity;
  }
  if (auth.type === "api_key") {
    return whyNotKey(auth);
  }
  // A client's own tokens say nothing of a person; identity is optional, as for a key.
  // mcp-client signs in to an MCP server itself and asks it who that is; web-sessions reads who
  // is signed in off the site's own pages.
  if (auth.type !== "oauth2") {
    return undefined;
  }
  return identity === undefined
    ? "a service people sign in to needs identity, to tell whose account a sign-in is"
    : whyNotSignIn(auth);
};

/** Why an OAuth sign-in's parameters cannot be taken: connect sets the ones it relies on. */
const whyNotSignIn = (
  auth: Extract<Service["auth"], { type: "oauth2" }>
): string | undefined => {
  if (
    auth.scope_param !== undefined &&
    ((auth.scope_param !== "scope" && RESERVED.has(auth.scope_param)) ||
      Object.hasOwn(auth.authorization_params ?? {}, auth.scope_param))
  ) {
    return `scope_param may not be ${auth.scope_param}`;
  }
  const reserved = Object.keys(auth.authorization_params ?? {}).find((name) =>
    RESERVED.has(name)
  );
  return reserved === undefined
    ? undefined
    : `authorization_params may not set ${reserved}; connect sets it`;
};

// Everything about signing in but the scopes, which each service of a suite has its own of: the
// sign-in, and whether and how an account gives its site.
const signInOf = (service: Service) =>
  JSON.stringify([
    service.auth.type === "oauth2"
      ? { ...service.auth, scopes: [] }
      : service.auth,
    service.site ?? null,
  ]);

/** Why a service cannot join its suite as it is, if it cannot. */
const whyNotInSuite = Effect.fnUntraced(function* whyNotInSuite(
  service: Service
) {
  const suite = suiteOf(service);
  const members = yield* membersOf(suite);
  const others = members.filter((member) => member.id !== service.id);
  // A suite is all web_session or none, its own earlier description included: web-sessions' list
  // would otherwise mark the other kind's accounts as needing a sign-in and stop their renewal.
  const otherKind = members.find(
    (member) => isWebSession(member) !== isWebSession(service)
  );
  if (otherKind !== undefined) {
    const kind = isWebSession(service) ? "is" : "is not";
    return `a suite is one or the other: ${service.id} ${kind} used through a site's own pages and ${otherKind.id} in ${suite} is the other kind; connect::services::remove forgets ${otherKind.id} first`;
  }
  const other = (yield* services.get(suite)).pipe(Option.getOrUndefined);
  if (
    other !== undefined &&
    other.id !== service.id &&
    suiteOf(other) !== suite
  ) {
    return `${suite} is a service of its own and cannot be a suite`;
  }
  if (
    // With no suite named, the suite is the service's own id: `others` are its members.
    service.suite === undefined &&
    others.length > 0
  ) {
    return `${service.id} is the suite of other services; register it with suite ${service.id}`;
  }
  const differs = others.find(
    (member) => signInOf(member) !== signInOf(service)
  );
  return differs === undefined
    ? undefined
    : `${service.name} signs in differently from ${differs.name}, which is in the same suite: a suite has one sign-in`;
});

/**
 * Why a service whose own worker reads its key cannot be registered by this caller, if it cannot:
 * the first worker to register an id owns it, so only the worker named exactly like the id (or the
 * one whoever runs the engine pins in CONNECT_SERVICE_OWNERS) may, and its accounts are its own,
 * never a suite's another worker's keys are in.
 */
const whyNotOwnerRead = Effect.fnUntraced(function* whyNotOwnerRead(
  service: Service
) {
  if (suiteOf(service) !== service.id) {
    return `${service.id} has its own worker read its key, so it keeps a suite of its own; it names ${suiteOf(service)}`;
  }
  const caller = (yield* CurrentInvocation)?.caller?.worker;
  const reader = (yield* PinnedOwners)[service.id] ?? service.id;
  return caller === reader
    ? undefined
    : `${service.id} has its own worker read its key, which only the worker ${reader} may register`;
});

export const registerServiceLive = implement(registerService, (service) =>
  Effect.gen(function* registerServiceHandler() {
    const log = yield* EvlogLogger;
    log.set({ connect: { service: service.id, suite: suiteOf(service) } });
    const reason = whyNot(service) ?? (yield* whyNotInSuite(service));
    if (reason !== undefined) {
      return yield* new ServiceRejected({ reason });
    }
    // A site's services come only from the site's own worker, so no other worker takes a site's
    // suite or adds a service to its accounts.
    const { auth } = service;
    if (auth.type === "web_session" && !(yield* servesSite(auth.site))) {
      return yield* new ServiceRejected({
        reason: `${service.id} is a service of the site ${auth.site}: only the worker ${auth.site} (or the one CONNECT_SERVICE_OWNERS names for it) registers its services`,
      });
    }
    // A key its own worker reads leaves connect: only for a service whoever runs the engine
    // listed, whatever the description says.
    if (
      auth.type === "api_key" &&
      auth.read_by === "owner" &&
      !(yield* Operator).ownerReads.includes(service.id)
    ) {
      return yield* new ServiceRejected({
        reason: `${service.id} asks that its own worker read its key (auth.read_by: owner), which only a service named in CONNECT_OWNER_READS may`,
      });
    }
    if (auth.type === "api_key" && auth.read_by === "owner") {
      const why = yield* whyNotOwnerRead(service);
      if (why !== undefined) {
        return yield* new ServiceRejected({ reason: why });
      }
    }
    yield* claim(service.id);
    yield* services.set(service.id, service);
    return {
      service: service.id,
      sign_in_url: signInUrl(yield* publicUrl, service.id),
    };
  })
);

/** A key saved on the page for a service and never connected: offered, or said to be unusable. */
interface SavedShown {
  saved_key?: true;
  saved_key_unusable?: true;
}

const savedKeyOf = (
  id: string,
  saved: ReadonlyMap<string, boolean>
): SavedShown => {
  const usable = saved.get(id);
  if (usable === undefined) {
    return {};
  }
  return usable ? { saved_key: true } : { saved_key_unusable: true };
};

/** The worker that registered a service, when connect knows it. */
const ownedBy = (id: string, owners: ReadonlyMap<string, string>) => {
  const owner = owners.get(id);
  return owner === undefined ? {} : { owner };
};

/**
 * What the page tells a person about connecting a service, with `part_of` kept only when that
 * service is the same worker's: another worker cannot draw its service on someone else's row.
 */
const connectingOf = (
  { connecting, id }: Service,
  owners: ReadonlyMap<string, string>
) => {
  if (connecting === undefined) {
    return {};
  }
  const { part_of: parent, ...rest } = connecting;
  const owner = owners.get(id);
  const sameWorker =
    parent !== undefined && owner !== undefined && owners.get(parent) === owner;
  return { connecting: sameWorker ? connecting : rest };
};

export const listServicesLive = implement(listServices, () =>
  Effect.gen(function* listServicesHandler() {
    const base = yield* publicUrl;
    const records = yield* accountsOf();
    // Only what a person can use now: a service whose worker has gone is not offered.
    const known = yield* liveServices(yield* services.list);
    // Each service's worker: it names who reads a key its own worker reads, and a row another
    // service is drawn on must be the same worker's.
    const owners = new Map<string, string>();
    for (const service of known) {
      const owner = yield* ownerOf(service.id);
      if (Option.isSome(owner)) {
        owners.set(service.id, owner.value);
      }
    }
    // Keys a person saved on the page and never connected: offered as one step on their row.
    const store = yield* TokenStore;
    // Offered only where connecting it is allowed (savedKeyUsable); elsewhere the row says to
    // paste it again.
    const saved = new Map<string, boolean>();
    for (const service of known) {
      const unconnected =
        service.auth.type === "api_key" &&
        !records.some((record) => record.service === suiteOf(service));
      const kept = unconnected
        ? yield* store
            .readersOf(savedKeyName(service.id))
            .pipe(Effect.orElseSucceed(() => Option.none()))
        : Option.none();
      if (Option.isSome(kept)) {
        saved.set(service.id, savedKeyUsable(service, known));
      }
    }
    const off = yield* SelfFetch.use((self) => self.last);
    const listed = {
      services: known
        .toSorted((a, b) => a.id.localeCompare(b.id))
        .map((service) => ({
          accounts: records
            .filter(
              (record) =>
                record.service === suiteOf(service) &&
                onOf(record)[service.id] !== undefined
            )
            .map((record) => record.account),
          id: service.id,
          name: service.name,
          sign_in_url: signInUrl(base, service.id),
          ...(service.site === undefined ? {} : { site: service.site.name }),
          ...signInWithOf(service),
          ...inputsOf(service),
          ...keyOf(service, owners.get(service.id)),
          ...connectingOf(service, owners),
          ...ownedBy(service.id, owners),
          ...savedKeyOf(service.id, saved),
          suite: suiteOf(service),
          suite_name: suiteName(service),
          takes: takesOf(service),
        })),
    };
    return Option.isSome(off) ? { ...listed, warning: off.value } : listed;
  })
);

const clientState = (set: boolean, registers: boolean) => {
  if (set) {
    return "set" as const;
  }
  return registers ? ("registers_itself" as const) : ("needed" as const);
};

/** Each suite people sign in to, with the app it signs in with. */
const clientStates = Effect.fnUntraced(function* clientStates() {
  const redirect = `${yield* publicUrl}/connect/callback`;
  return yield* Effect.forEach(
    suitesOf((yield* services.list).filter(isOAuth)),
    Effect.fnUntraced(function* stateOf({ members, name, suite }) {
      const [first] = members;
      const operator = yield* operatorClients.get(suite);
      // Set only when it would be used: at where the suite signs in now.
      const used =
        first !== undefined && isOAuth(first) && (yield* operatorSet(first));
      const registers =
        first?.auth.type === "oauth2" && first.auth.client.type === "dynamic";
      return {
        ...(Option.isSome(operator)
          ? { client_id: operator.value.client_id }
          : {}),
        name,
        redirect_uri: redirect,
        services: members.map((member) => member.id),
        state: clientState(used, registers),
        suite,
      };
    }),
    { concurrency: "unbounded" }
  );
});

export const listClientsLive = implement(listClients, () =>
  Effect.gen(function* listClientsHandler() {
    const clients = yield* clientStates();
    const log = yield* EvlogLogger;
    log.set({
      connect: {
        needed: clients
          .filter((client) => client.state === "needed")
          .map((client) => client.suite),
      },
    });
    return { clients };
  })
);

/**
 * The app a call is about: the suite, and its service at the site given when its apps belong to
 * one site, refused when that site is not one of the service's or the service takes no app.
 */
const appAt = Effect.fnUntraced(function* appAt(input: {
  readonly service: string;
  readonly site?: string;
}) {
  const found = yield* findSuite(input.service);
  if (found.service.site !== undefined) {
    const site = input.site?.toLowerCase();
    if (
      site === undefined ||
      !isSite(found.service, site, placeOf(yield* publicUrl))
    ) {
      return yield* new ServiceRejected({
        reason: `${suiteName(found.service)}'s apps belong to one site: give the site this one was registered at`,
      });
    }
  }
  // The app belongs to the issuer it was registered with, at its site.
  const service = atSite(found.service, input.site?.toLowerCase());
  if (!isOAuth(service)) {
    return yield* new ServiceRejected({
      reason: `${suiteName(service)} takes a key; it has no OAuth app`,
    });
  }
  return { service, suite: found.suite };
});

/**
 * Sets a suite's OAuth app, its client secret named by reference, binding that reference to the
 * app and where it signs in before anything can read it. The app record is one write: once it
 * lands, the app is set.
 */
const commitApp = Effect.fnUntraced(function* commitApp(
  app: Effect.Success<ReturnType<typeof appAt>>,
  clientId: string,
  clientSecret: string | undefined,
  /** Told just before the app record is sent, once nothing can refuse it any more. */
  sending: Effect.Effect<void> = Effect.void
) {
  const { service, suite } = app;
  if (clientSecret !== undefined) {
    const name = keyName(clientSecret);
    if (name === undefined) {
      return yield* new ServiceRejected({
        reason: `${clientSecret} names a sign-in; a client secret is kept under a name of its own`,
      });
    }
    const why = yield* keepClientSecret(
      name,
      {
        signsInAt: signsInAt(service.auth),
        sited: service.site !== undefined,
        suite,
      },
      Option.getOrUndefined(yield* operatorClients.get(suite))
    );
    if (why !== undefined) {
      return yield* new ServiceRejected({ reason: why });
    }
  }
  // Accounts signed in with the app used before keep it until they sign in again.
  yield* sending;
  yield* operatorClients.set(suite, {
    client_id: clientId,
    ...(clientSecret === undefined ? {} : { client_secret: clientSecret }),
    signs_in_at: signsInAt(service.auth),
  });
});

/** What the Accounts page shows of a suite's app. */
const answerFor = Effect.fnUntraced(function* answerFor(suite: string) {
  const state = (yield* clientStates()).find(
    (client) => client.suite === suite
  );
  if (state === undefined) {
    return yield* new ServiceRejected({ reason: `${suite} has no services` });
  }
  return state;
});

export const setClientLive = implement(setClient, (input) =>
  Effect.gen(function* setClientHandler() {
    const log = yield* EvlogLogger;
    const app = yield* appAt(input);
    log.set({ connect: { suite: app.suite } });
    yield* commitApp(app, input.client_id, input.client_secret);
    return yield* answerFor(app.suite);
  })
);

/** What the page is told of an app just set when its state cannot be read back. */
const setAnswer = Effect.fnUntraced(function* setAnswer(
  { service, suite }: Effect.Success<ReturnType<typeof appAt>>,
  clientId: string
) {
  const answer: typeof keepClientSecretFn.output.Type = {
    client_id: clientId,
    name: suiteName(service),
    redirect_uri: `${yield* publicUrl}/connect/callback`,
    services: [service.id],
    state: "set",
    suite,
  };
  return answer;
});

/**
 * After this call's app record was written: the secret the app before it named goes, when that
 * record was read and decoded and named one connect kept; and when a decoded read shows another
 * save's record written after this one, this call's own secret goes, the loser of the two. A read
 * that fails or does not decode removes nothing.
 */
const retireAfterCommit = Effect.fnUntraced(function* retireAfterCommit(
  suite: string,
  reference: string,
  before: Read<typeof OperatorClient.Type>
) {
  const displaced =
    before._tag === "present" ? keptIn(before.value.client_secret) : undefined;
  if (displaced !== undefined && `secret://${displaced}` !== reference) {
    yield* removeKept(displaced);
  }
  const now = yield* operatorClients.read(suite);
  const own = keptIn(reference);
  if (
    now._tag === "present" &&
    now.value.client_secret !== reference &&
    own !== undefined
  ) {
    yield* removeKept(own);
  }
});

const NOT_KEPT = "The client secret could not be kept. Try again in a moment.";

export const keepClientSecretLive = implement(keepClientSecretFn, (input) =>
  Effect.gen(function* keepClientSecretHandler() {
    const log = yield* EvlogLogger;
    const app = yield* appAt(input);
    log.set({ connect: { suite: app.suite } });
    const name = keptName(app.suite);
    const reference = `secret://${name}`;
    // The app this one replaces, read before anything is written: its secret is retired only
    // when this read decoded it.
    const before = yield* operatorClients.read(app.suite);
    // Bound to this app and where it signs in before it holds anything: no other app, address or
    // key ever reads it. A name already taken is somebody else's, and nothing is made.
    if (
      !(yield* bindClientSecret(name, app.suite, signsInAt(app.service.auth)))
    ) {
      return yield* new ServiceRejected({ reason: NOT_KEPT });
    }
    const sent = { yes: false };
    yield* Effect.gen(function* storeAndCommit() {
      const written = yield* (yield* TokenStore)
        .write(name, Redacted.make(input.secret), Option.none())
        .pipe(Effect.orElseSucceed(() => false));
      if (!written) {
        return yield* new ServiceRejected({ reason: NOT_KEPT });
      }
      // The commit point: one write of the app record naming it.
      yield* commitApp(
        app,
        input.client_id,
        reference,
        Effect.sync(() => {
          sent.yes = true;
        })
      );
    }).pipe(
      // Before the commit point the app set before stays as it was. What this call made goes
      // only while no record naming it was ever sent; once one was, it may land late, so the
      // secret stays, unreferenced at worst.
      Effect.onError(() =>
        sent.yes
          ? Effect.logWarning(
              "a client secret was kept; its app may not name it"
            )
          : removeKept(name)
      )
    );
    // Past it nothing takes the new secret back.
    yield* retireAfterCommit(app.suite, reference, before);
    return yield* answerFor(app.suite).pipe(
      Effect.catchCause(() =>
        Effect.logWarning("the app was set; its state could not be read").pipe(
          Effect.andThen(setAnswer(app, input.client_id))
        )
      )
    );
  })
);
