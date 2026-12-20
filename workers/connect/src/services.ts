// Services and the OAuth apps they sign in with: a service worker registers its description, and
// whoever runs the engine gives connect an app for a suite that cannot register one itself.
import { Effect, Option, Predicate, Redacted, Schema } from "effect";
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
import { publicHost, safeAddress } from "./addresses.ts";
import { whyNotAmazon } from "./amazon-sites.ts";
import { callbackUri, configuredBase } from "./callback.ts";
import { keepClientSecret } from "./client-secrets.ts";
import { whyNotConnecting } from "./connecting.ts";
import {
  isOAuth,
  isStepsDescription,
  listClients,
  listServices,
  registerService,
  ServiceId,
  keepClientSecretFn,
  setClient,
  MOST_KEY_FIELDS,
  readByOwner,
} from "./contracts.ts";
import type { KeyField, Service } from "./contracts.ts";
import {
  acceptedFor,
  Declaring,
  heldBack,
  suiteRefused,
  inFile,
} from "./declared-entries.ts";
import { closedSuite } from "./declared-gate.ts";
import {
  declaredRow,
  heldRow,
  listedWorkers,
  nameRunning,
  ownerState,
} from "./declared-rows.ts";
import { groupsIn } from "./discovered-bounds.ts";
import { serviceRejected } from "./failures.ts";
import { whyNotInputs } from "./inputs.ts";
import { keptName } from "./kept-client-secrets.ts";
import { whyNotKept } from "./kept-declared.ts";
import { bindClientSecret } from "./key-bindings-store.ts";
import { savedKeyName, savedKeyUsable } from "./key-bindings.ts";
import { whyNotMediaOrigins } from "./media.ts";
import { listedOperator, operatorClients } from "./oauth.ts";
import { Operator } from "./operator.ts";
import { ownPlace } from "./place.ts";
import { noteRegistration, refusedForPage } from "./refused-registrations.ts";
import { registering } from "./registering.ts";
import { whyNotHeaderLists } from "./request-headers.ts";
import { NAME_PATTERN } from "./said-spec.ts";
import { nameOf, say, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import {
  keepSecretAnswers,
  whyDropsSecretAnswers,
} from "./secret-answers-kept.ts";
import { areSecretEntries } from "./secret-answers.ts";
import { SelfFetch } from "./self-fetch.ts";
import {
  claim,
  listedServices,
  ownerOf,
  PinnedOwners,
  recordedOwnerOf,
  servesSite,
} from "./service-owners.ts";
import { settings } from "./settings.ts";
import { whyNotSigned } from "./signed.ts";
import { fetchRegisteredIcon } from "./site-icon-store.ts";
import { vendorPage } from "./site-icons.ts";
import { atSite, isSite, sampleRegion, whyNotSite } from "./sites.ts";
import { registerSteps, whyStepsHold } from "./steps-register.ts";
import {
  madeWithOf,
  markReplaced,
  rememberMadeWith,
  replaceableMembers,
  replaceMembers,
  signsInAlike,
} from "./suite-replaced.ts";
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

const validConfirmation = (address: string | undefined) => {
  if (address === undefined) {
    return true;
  }
  if (!URL.canParse(address) || !address.startsWith("https://")) {
    return false;
  }
  const url = new URL(address);
  return url.username === "" && url.password === "" && url.hash === "";
};

const validIssuers = (
  issuer: NonNullable<Service["identity"]>["issuer"],
  sited: boolean
) => {
  if (Predicate.isString(issuer)) {
    return issuer.trim() !== "" && !issuer.includes("{site}");
  }
  return (
    !sited &&
    issuer !== undefined &&
    issuer.length > 0 &&
    issuer.every((value) => value.trim() !== "" && !value.includes("{site}"))
  );
};

const whyNotIdToken = (
  { auth, site }: Service,
  identity: NonNullable<Service["identity"]>
): Said | undefined => {
  if (auth.type !== "oauth2" || !auth.scopes.includes("openid")) {
    return say("services.id-token-openid");
  }
  if (
    identity.path !== undefined ||
    identity.url !== undefined ||
    !identity.id.trim() ||
    (identity.name ?? "").trim() === "" ||
    !validIssuers(identity.issuer, site !== undefined) ||
    !validConfirmation(identity.confirm_url) ||
    auth.token_path !== undefined ||
    !auth.issuer.startsWith("https://") ||
    (auth.token_endpoint !== undefined &&
      !auth.token_endpoint.startsWith("https://"))
  ) {
    return say("services.id-token-description");
  }
  return undefined;
};

/** Why a service's way of saying who is signed in cannot be taken, if it cannot. */
const whyNotIdentity = (service: Service): Said | undefined => {
  const { identity } = service;
  if (identity === undefined) {
    return undefined;
  }
  if (identity.from === "id_token") {
    return whyNotIdToken(service, identity);
  }
  if (identity.issuer !== undefined || identity.confirm_url !== undefined) {
    return say("services.id-token-description");
  }
  if ((identity.path === undefined) === (identity.url === undefined)) {
    return say("services.identity-path-or-url");
  }
  if (identity.path !== undefined && !identity.path.startsWith("/")) {
    return say("services.identity-path");
  }
  return identity.url !== undefined && !safeAddress(identity.url)
    ? say("services.identity-url")
    : undefined;
};

/** Why a key's placement cannot be taken, if it cannot. */
const whyNotKey = (
  auth: Extract<Service["auth"], { type: "api_key" }>
): Said | undefined => {
  if (auth.in === "basic") {
    return auth.name === undefined ? undefined : say("services.basic-no-name");
  }
  if (auth.name === undefined) {
    return say("services.key-needs-name", {
      place: say(
        auth.in === "query" ? "services.place.query" : "services.place.header"
      ),
    });
  }
  return auth.in === "header" && badHeader(auth.name)
    ? say("services.header-cannot-carry")
    : undefined;
};

/** Why the headers a service sends with every request cannot be taken, if they cannot. */
const whyNotHeaders = ({ api, auth }: Service): Said | undefined => {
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
    return say("services.headers-may-not-set");
  }
  const clientIdHeader = api.client_id_header;
  if (clientIdHeader === undefined) {
    return undefined;
  }
  if (carriesCredential(clientIdHeader)) {
    return say("services.client-id-header-may-not");
  }
  return auth.type === "oauth2"
    ? undefined
    : say("services.client-id-header-oauth");
};

/** Why a credential cannot be delivered to a stock worker as described, if it cannot. */
const whyNotDelivery = ({ auth, deliver }: Service): Said | undefined => {
  if (deliver === undefined) {
    return undefined;
  }
  if (keyName(`secret://${deliver.secret}`) === undefined) {
    return say("services.deliver-secret");
  }
  if (deliver.secret.includes("{ACCOUNT}") && deliver.account !== undefined) {
    return say("services.deliver-account");
  }
  if (auth.type === "web_session") {
    return say("services.deliver-web");
  }
  return auth.type === "mcp" || auth.type === "mcp_client"
    ? say("services.deliver-mcp")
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
    ...(api.media_origins ?? []),
    ...(auth.type === "mcp_client"
      ? [auth.url, ...(auth.sign_in_origins ?? [])]
      : []),
  ].filter((address) => address !== undefined);

/** Why an MCP server's declared sign-in origins cannot be taken: each must be a bare origin. */
const whyNotSignInOrigins = (auth: Service["auth"]): Said | undefined => {
  if (auth.type !== "mcp" && auth.type !== "mcp_client") {
    return undefined;
  }
  const notOrigin = (auth.sign_in_origins ?? []).find(
    (origin) => !URL.canParse(origin) || new URL(origin).origin !== origin
  );
  return notOrigin === undefined ? undefined : say("services.sign-in-origins");
};

/**
 * Why an Identity Center description cannot be taken: one sign-in per access portal, named by
 * it, at an address each account gives, in a suite of its own, delivered to no stock worker.
 */
const whyNotCenter = (service: Service): Said | undefined => {
  if (service.auth.type !== "aws_identity_center") {
    return undefined;
  }
  if (service.site?.kind !== "host") {
    return say("services.center-host");
  }
  if (service.identity !== undefined) {
    return say("services.center-identity");
  }
  if (service.suite !== undefined || service.deliver !== undefined) {
    return say("services.center-suite");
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
const whyNotDiscovered = ({ api, auth }: Service): Said | undefined => {
  const { discovered } = api;
  if (discovered === undefined) {
    return undefined;
  }
  if (
    auth.type !== "api_key" &&
    auth.type !== "oauth2" &&
    auth.type !== "pin"
  ) {
    return say("services.discovered-token");
  }
  if (
    !discovered.from.path.startsWith("/") ||
    discovered.from.path.startsWith("//")
  ) {
    return say("services.discovered-path");
  }
  const { address_group: address, host, same_group: same } = discovered.bounds;
  const groups = groupsIn(host);
  if (groups === undefined) {
    return say("services.discovered-regex");
  }
  if (!host.startsWith("^") || !host.endsWith("$")) {
    return say("services.discovered-whole");
  }
  // After the last group only a fixed domain of two labels or more: no pattern can reach any
  // host it likes.
  if (alternates(host)) {
    return say("services.discovered-alternation");
  }
  if (!FIXED_DOMAIN.test(host.slice(host.lastIndexOf(")") + 1))) {
    return say("services.discovered-fixed-domain");
  }
  if (same > groups || address > groups || same === address) {
    return say("services.discovered-groups", {
      count: same,
      count2: address,
      count3: groups,
    });
  }
  return whyNotKept(api);
};

/**
 * Why a sign-in by code cannot be taken: the person confirms the code at an https address that
 * shows it, connect asks for the token at a path that names the code's id, its three headers are
 * distinct, it says whose the account is, and it has no site of its own and is delivered nowhere.
 */
const whyNotPin = (service: Service): Said | undefined => {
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
    return say("services.pin-link");
  }
  if (
    auth.origin !== undefined &&
    (!URL.canParse(auth.origin) ||
      new URL(auth.origin).origin !== auth.origin ||
      !auth.origin.startsWith("https:"))
  ) {
    return say("services.pin-origin");
  }
  if (auth.origin !== undefined && !publicHost(new URL(auth.origin).hostname)) {
    return say("services.pin-origin-public");
  }
  if (!auth.start.path.startsWith("/") || !auth.poll.path.startsWith("/")) {
    return say("services.pin-paths");
  }
  if (!auth.poll.path.includes("{id}")) {
    return say("services.pin-poll-id");
  }
  const headers = [auth.name, auth.client_header, auth.product_header].map(
    (name) => name.toLowerCase()
  );
  if (
    new Set(headers).size !== headers.length ||
    headers.some((name) => name === "" || name === "authorization")
  ) {
    return say("services.pin-headers");
  }
  if (auth.product.trim() === "") {
    return say("services.pin-product");
  }
  if (service.identity === undefined) {
    return say("services.pin-identity");
  }
  return service.site === undefined && service.deliver === undefined
    ? undefined
    : say("services.pin-no-site");
};

/** Why a service's discovered origins, its sign-in by code or its inputs cannot be taken, if one cannot. */
const whyNotDiscoveredPinOrInputs = (service: Service): Said | undefined =>
  whyNotDiscovered(service) ?? whyNotPin(service) ?? whyNotInputs(service);

/** Why a sign-in as a device (Identity Center's, or an Amazon device's) cannot be taken. */
const whyNotDevice = (service: Service): Said | undefined =>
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
const whyNotKeyFieldsOrConnecting = (service: Service): Said | undefined =>
  whyNotKeyFields(service) ?? whyNotConnecting(service);

/** Why a key service's plain fields cannot be taken, if they cannot. */
const whyNotKeyFields = ({ auth }: Service): Said | undefined => {
  if (auth.type !== "api_key" || auth.fields === undefined) {
    return undefined;
  }
  if (auth.fields.length > MOST_KEY_FIELDS) {
    return say("services.key-fields-most", {
      count: auth.fields.length,
      count2: MOST_KEY_FIELDS,
    });
  }
  const names = auth.fields.map(({ name }) => name);
  // A plain field is shown and kept as it is typed: a secret goes in the key, never beside it.
  const secretLike = names.find((name) => SECRET_LIKE.test(name));
  if (secretLike !== undefined) {
    return say("services.key-fields-secret");
  }
  const twice = names.find((name, at) => names.indexOf(name) !== at);
  return twice === undefined ? undefined : say("services.key-fields-twice");
};

/** What the page asks beside a key, and who reads the key when its own worker does. */
interface KeyShown {
  fields?: readonly KeyField[];
  key_labels?: { readonly user: string; readonly key: string };
  read_by_owner?: string;
}

/** What the page asks for a service whose address is each account's own: the site, and its region. */
const siteOf = ({ site }: Service) => {
  if (site === undefined) {
    return {};
  }
  const fields = {
    site: site.name,
    site_example: site.example,
    site_kind: site.kind,
  };
  return site.region === undefined
    ? fields
    : { ...fields, site_region: site.region };
};

/** For an Amazon device sign-in: whose account the page's button signs in with. */
const signInWithOf = (service: Service): { readonly sign_in_with?: string } =>
  service.auth.type === "amazon_device" ? { sign_in_with: "Amazon" } : {};

const keyOf = (service: Service, owner: string | undefined) => {
  const { auth } = service;
  const shown: KeyShown = {};
  // A client is linked like a key: its id as the account's user, its secret as the key.
  if (auth.type === "client_credentials") {
    shown.key_labels = { key: "Client secret", user: "Client ID" };
  }
  if (auth.type === "api_key" && auth.fields !== undefined) {
    shown.fields = auth.fields;
  }
  if (readByOwner(service) && owner !== undefined) {
    shown.read_by_owner = owner;
  }
  return shown;
};

/** Why a description's error codes cannot be read: `at` must be a JSON pointer. */
const isPointer = (pointer: string) =>
  pointer === "" || pointer.startsWith("/");

const isOnePointer = Schema.is(Schema.String);

/** A description's error pointers, one or several, as a list. */
const pointersOf = (at: string | readonly string[]): readonly string[] =>
  isOnePointer(at) ? [at] : at;

const whyNotErrors = ({ errors }: Service): Said | undefined => {
  if (errors === undefined) {
    return undefined;
  }
  return pointersOf(errors.at).every(isPointer)
    ? undefined
    : say("services.errors-at");
};

/**
 * A value a service puts in a refusal's body: a code (invalid_auth) or a message as it writes it
 * (Invalid access token), 1 to 200 characters, no control character, and nothing blank or
 * invisible (a space, a zero-width or other format character) at either end.
 */
const REFUSAL_VALUE =
  /^[^\s\p{Cc}\p{Cf}\p{Z}](?:[^\p{Cc}]{0,198}[^\s\p{Cc}\p{Cf}\p{Z}])?$/u;

/**
 * Why `api.token_refused` cannot be taken: its field a dotted path of plain names or an array's
 * index (errors.0.message), and at least one value, each a code or a message as the service writes
 * it. A field or a value that could never match would leave a refused token reading as something
 * else, so it is refused here.
 */
const whyNotTokenRefused = ({ api }: Service): Said | undefined => {
  const refused = api.token_refused;
  if (refused === undefined) {
    return undefined;
  }
  const fieldOk = refused.field
    .split(".")
    .every((part) => /^[A-Za-z0-9_-]{1,64}$/u.test(part));
  const valuesOk =
    refused.values.length > 0 &&
    refused.values.length <= 32 &&
    refused.values.every((value) => REFUSAL_VALUE.test(value));
  return fieldOk && valuesOk ? undefined : say("services.token-refused");
};

/** Why `api.secret_answers` cannot be taken: each entry a path that selects some endpoints. */
const whyNotSecretAnswers = ({ api }: Service): Said | undefined =>
  areSecretEntries(api.secret_answers ?? [])
    ? undefined
    : say("services.secret-answers");

const whyNotVendor = (service: Service) =>
  service.vendor_site !== undefined && !vendorPage(service)
    ? say("services.unsafe-address")
    : undefined;

/** Why one of a description's parts cannot be taken: headers, signing, devices, inputs, keys, errors. */
const whyNotParts = (service: Service): Said | undefined =>
  whyNotVendor(service) ??
  whyNotSecretAnswers(service) ??
  whyNotMediaOrigins(service) ??
  whyNotHeaders(service) ??
  whyNotHeaderLists(service) ??
  whyNotSigned(service) ??
  whyNotDevice(service) ??
  whyNotDiscoveredPinOrInputs(service) ??
  whyNotKeyFieldsOrConnecting(service) ??
  whyNotErrors(service) ??
  whyNotTokenRefused(service);

/** Why a service's description cannot be taken, if it cannot. */
export const whyNot = (given: Service): Said | undefined => {
  // A name connect may put into its own words: so it is held to plain characters, here.
  if (!NAME_PATTERN.test(given.name)) {
    return say("services.bad-name");
  }
  if (given.suite !== undefined && !NAME_PATTERN.test(given.suite.name)) {
    return say("services.bad-suite-name");
  }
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
    return say("services.unsafe-address");
  }
  const badHeaders = whyNotParts(service);
  if (badHeaders !== undefined) {
    return badHeaders;
  }
  // Where a declared service's copy goes is named beside its description, by whoever runs the
  // engine: never in a description, whoever gives it.
  if (given.store_as !== undefined) {
    return say("services.store-as-declared");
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
    return say("services.web-site-suite");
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
    ? say("services.needs-identity")
    : whyNotSignIn(auth);
};

/** Why an OAuth sign-in's parameters cannot be taken: connect sets the ones it relies on. */
const whyNotSignIn = (
  auth: Extract<Service["auth"], { type: "oauth2" }>
): Said | undefined => {
  if (
    auth.scope_param !== undefined &&
    ((auth.scope_param !== "scope" && RESERVED.has(auth.scope_param)) ||
      Object.hasOwn(auth.authorization_params ?? {}, auth.scope_param))
  ) {
    return say("services.scope-param");
  }
  const reserved = Object.keys(auth.authorization_params ?? {}).find((name) =>
    RESERVED.has(name)
  );
  return reserved === undefined
    ? undefined
    : say("services.authorization-params");
};

/** Why a service cannot join its suite as it is, if it cannot. */
const whyNotInSuite = Effect.fnUntraced(function* whyNotInSuite(
  service: Service,
  /** Members this registration replaces, judged as already gone. */
  replaced: ReadonlySet<string>
) {
  const suite = suiteOf(service);
  const members = (yield* membersOf(suite)).filter(
    (member) => !replaced.has(member.id)
  );
  const others = members.filter((member) => member.id !== service.id);
  // A suite is all web_session or none, its own earlier description included: web-sessions' list
  // would otherwise mark the other kind's accounts as needing a sign-in and stop their renewal.
  const otherKind = members.find(
    (member) => isWebSession(member) !== isWebSession(service)
  );
  if (otherKind !== undefined) {
    return say("services.suite-kind", {
      kind: say(isWebSession(service) ? "services.is" : "services.is-not"),
      service: nameOf(service),
      service2: nameOf(otherKind),
      suite: suiteNameOf(service),
    });
  }
  const other = (yield* services.get(suite)).pipe(Option.getOrUndefined);
  if (
    other !== undefined &&
    other.id !== service.id &&
    !replaced.has(other.id) &&
    suiteOf(other) !== suite
  ) {
    return say("services.suite-is-service", { suite: suiteNameOf(service) });
  }
  if (
    // With no suite named, the suite is the service's own id: `others` are its members.
    service.suite === undefined &&
    others.length > 0
  ) {
    return say("services.suite-of-others", { service: nameOf(service) });
  }
  const differs = others.find((member) => !signsInAlike(member, service));
  return differs === undefined
    ? undefined
    : say("services.suite-differs", {
        service: nameOf(service),
        service2: nameOf(differs),
      });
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
    return say("services.owner-read-suite", {
      service: nameOf(service),
      suite: suiteNameOf(service),
    });
  }
  const caller = (yield* CurrentInvocation)?.caller?.worker;
  const reader = (yield* PinnedOwners)[service.id] ?? service.id;
  // A worker's name: the id, or the one whoever runs the engine pinned for it.
  return caller === reader
    ? undefined
    : say("services.owner-read-worker", { service: nameOf(service) });
});

export const registerServiceLive = implement(registerService, (service) =>
  Effect.gen(function* registerServiceHandler() {
    if (!Schema.is(ServiceId)(service.id)) {
      return yield* serviceRejected(say("services.bad-id"));
    }
    const log = yield* EvlogLogger;
    if (isStepsDescription(service)) {
      log.set({ connect: { service: service.id, signs_in: "worker_steps" } });
      return yield* registerSteps(service);
    }
    log.set({ connect: { service: service.id, suite: suiteOf(service) } });
    const reason = whyNot(service);
    if (reason !== undefined) {
      return yield* serviceRejected(reason);
    }
    // An MCP server whose accounts are mcp-client entries is declared by whoever runs the engine,
    // never registered by a worker, for now.
    if (service.auth.type === "mcp_client" && !(yield* Declaring)) {
      return yield* serviceRejected(
        say("services.mcp-client-declared", { service: nameOf(service) })
      );
    }
    // A suite a declaration closed takes no worker's service, so none can sign an account in for
    // it, or turn its declared service on, from anywhere else; the refusal names the declaration
    // by its id, and connect::declared::status lists it under that declaration. (An id the file
    // names is refused by its owner's claim, below.)
    const closed =
      (yield* Declaring) || (yield* inFile(service.id))
        ? undefined
        : yield* closedSuite(suiteOf(service));
    // Connect could not read what closes a suite: a hiccup, not a refusal. It fails the call as
    // one the caller's kit tries again (a defect reaches it as CallFailed), never as
    // ServiceRejected, which a kit takes as final and so would leave an unrelated service
    // unregistered until its worker restarts.
    if (closed?.by === null) {
      return yield* Effect.die(
        new Error("connect could not read which suites a declaration closes")
      );
    }
    if (closed !== undefined) {
      log.set({ connect: { closed_by: closed.by } });
      yield* suiteRefused(closed.by, service.id);
      return yield* serviceRejected(
        say("services.declared-suite", {
          service: nameOf(service),
          service2: nameOf({ id: closed.by }),
        })
      );
    }
    // A site's services come only from the site's own worker, so no other worker takes a site's
    // suite or adds a service to its accounts.
    const { auth } = service;
    if (auth.type === "web_session" && !(yield* servesSite(auth.site))) {
      return yield* serviceRejected(
        say("services.site-worker-only", { service: nameOf(service) })
      );
    }
    // A key its own worker reads leaves connect, and so does a client's minted token: only for a
    // service whoever runs the engine listed, whatever the description says.
    if (
      readByOwner(service) &&
      !(yield* Operator).ownerReads.includes(service.id)
    ) {
      return yield* serviceRejected(
        say("services.owner-reads-listed", { service: nameOf(service) })
      );
    }
    if (readByOwner(service)) {
      const why = yield* whyNotOwnerRead(service);
      if (why !== undefined) {
        return yield* serviceRejected(why);
      }
    }
    return yield* stored(service);
  }).pipe(
    Effect.tapError((failure) => noteRegistration(service.id, failure)),
    Effect.tap(() => noteRegistration(service.id)),
    registering,
    Effect.tap(() =>
      isStepsDescription(service)
        ? Effect.void
        : fetchRegisteredIcon(service).pipe(Effect.asVoid)
    )
  )
);

/**
 * Judge a service against what is stored and store it, one registration at a time. A worker
 * registering a new shape of its own services over the old (or the old over the new, after a
 * rollback) replaces the members of the suite it owns that sign in differently: every refusal is
 * decided with them judged as gone, and they are replaced only after the description is written.
 */
const stored = (service: Service) =>
  Effect.gen(function* storedService() {
    // A path whose answers hold key material stays named while accounts use the service, its
    // description removed or not: read under the lock, so no registration between the read and the
    // write can drop it.
    const held = yield* whyStepsHold(service.id);
    if (Option.isSome(held)) {
      return yield* serviceRejected(held.value);
    }
    const before = yield* services.get(service.id);
    const narrowed = yield* whyDropsSecretAnswers(before, service);
    if (narrowed !== undefined) {
      return yield* serviceRejected(narrowed);
    }
    const replaced = yield* replaceableMembers(service);
    const suiteReason = yield* whyNotInSuite(
      service,
      new Set(replaced.map(({ id }) => id))
    );
    if (suiteReason !== undefined) {
      return yield* serviceRejected(suiteReason);
    }
    yield* claim(service.id, nameOf(service));
    // Nothing refuses it now: accounts whose credential it changes are asked to sign in again
    // before it is written, so none is used under it with what it was not made with.
    yield* markReplaced(
      service,
      replaced,
      before,
      yield* madeWithOf(suiteOf(service))
    );
    yield* services.set(service.id, service);
    // What its suite's accounts are made with from now on, kept past a removal.
    yield* rememberMadeWith(service);
    // Taken: what it names is what stays protected, after a remove too.
    yield* keepSecretAnswers(service);
    yield* replaceMembers(replaced);
    return {
      service: service.id,
      sign_in_url: signInUrl(yield* publicUrl, service.id),
    };
  });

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

/** A declared service's row, when it is one. */
const declaredOf = <A>(row: A | undefined): { declared?: A } =>
  row === undefined ? {} : { declared: row };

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
    // A successful retry replaces a refusal with a service. Read both before it can do so.
    const [descriptions, refusals] = yield* Effect.all([
      services.list,
      refusedForPage,
    ]).pipe(registering);
    const { offered: known, unserved: stopped } =
      yield* listedServices(descriptions);
    const unserved = stopped
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .map((service) => ({
        id: service.id,
        name: service.name,
        suite: suiteOf(service),
        suite_name: suiteName(service),
      }));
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
      // A suite whose key only its owner reads connects a key only as pasted: the page asks again.
      if (Option.isSome(kept)) {
        saved.set(
          service.id,
          savedKeyUsable(service, known) &&
            !known.some(
              (member) =>
                suiteOf(member) === suiteOf(service) && readByOwner(member)
            )
        );
      }
    }
    // A declared service's row: whether its owner runs, and where its copy stands. The engine is
    // asked who runs only when something is declared.
    const declaredRows = new Map<
      string,
      Effect.Success<ReturnType<typeof declaredRow>>
    >();
    let workers: Effect.Success<typeof listedWorkers> | undefined;
    for (const service of known) {
      const declared = yield* acceptedFor(service.id);
      if (declared !== undefined) {
        workers ??= yield* listedWorkers;
        declaredRows.set(
          service.id,
          yield* declaredRow(service, declared, ownerState(declared, workers))
        );
      } else if (yield* heldBack(service.id)) {
        // Refused, or declared before a file that did not read: kept, and said so.
        workers ??= yield* listedWorkers;
        const owner = yield* recordedOwnerOf(service.id);
        declaredRows.set(
          service.id,
          heldRow(nameRunning(Option.getOrUndefined(owner), workers))
        );
      }
    }
    // The workers a row may name: none for a declared service.
    const named = new Map([...owners].filter(([id]) => !declaredRows.has(id)));
    const off = yield* SelfFetch.use((self) => self.last);
    const offeredRows = {
      ...refusals,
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
          ...siteOf(service),
          ...signInWithOf(service),
          ...inputsOf(service),
          // A declared row names no worker: not its owner, nor the one that reads its key.
          ...keyOf(service, named.get(service.id)),
          ...connectingOf(service, owners),
          ...ownedBy(service.id, named),
          ...declaredOf(declaredRows.get(service.id)),
          ...savedKeyOf(service.id, saved),
          suite: suiteOf(service),
          suite_name: suiteName(service),
          takes: takesOf(service),
        })),
    };
    const listed =
      unserved.length === 0 ? offeredRows : { ...offeredRows, unserved };
    return Option.isSome(off) ? { ...listed, warning: off.value } : listed;
  })
);

const clientState = (set: boolean, registers: boolean) => {
  if (set) {
    return "set" as const;
  }
  return registers ? ("registers_itself" as const) : ("needed" as const);
};

/** A planned address is for setup only. It never selects the callback for a sign-in. */
const redirects = Effect.gen(function* redirects() {
  const next = configuredBase(
    (yield* settings.get).next_public_url,
    (yield* Operator).signInHereLoopback
  );
  const active = { redirect_uri: callbackUri(yield* publicUrl) };
  return Option.isSome(next)
    ? { ...active, next_redirect_uri: callbackUri(next.value) }
    : active;
});

const recordedRedirect = (active: string, recorded: string | undefined) => {
  if (recorded === undefined) {
    return {};
  }
  const setup = { registered_redirect_uri: recorded };
  return recorded === active
    ? setup
    : { ...setup, redirect_changed: true as const };
};

/** Each suite people sign in to, with the app it signs in with. */
const clientStates = Effect.fnUntraced(function* clientStates() {
  const active = yield* redirects;
  return yield* Effect.forEach(
    suitesOf((yield* services.list).filter(isOAuth)),
    Effect.fnUntraced(function* stateOf({ members, name, suite }) {
      const [first] = members;
      const operator =
        first !== undefined && isOAuth(first)
          ? yield* listedOperator(first)
          : Option.none();
      const registers =
        first?.auth.type === "oauth2" && first.auth.client.type === "dynamic";
      return {
        ...(Option.isSome(operator)
          ? {
              client_id: operator.value.client_id,
              ...recordedRedirect(
                active.redirect_uri,
                operator.value.registered_redirect_uri
              ),
            }
          : {}),
        name,
        ...active,
        services: members.map((member) => member.id),
        state: clientState(Option.isSome(operator), registers),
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
    if (site === undefined || !isSite(found.service, site, yield* ownPlace)) {
      return yield* serviceRejected(
        say("services.apps-one-site", { suite: suiteNameOf(found.service) })
      );
    }
  }
  // The app belongs to the issuer it was registered with, at its site.
  const service = atSite(found.service, input.site?.toLowerCase());
  if (!isOAuth(service)) {
    return yield* serviceRejected(
      say("services.takes-key", { suite: suiteNameOf(service) })
    );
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
  clientSecret: string | undefined
) {
  const { service, suite } = app;
  if (clientSecret !== undefined) {
    const name = keyName(clientSecret);
    if (name === undefined) {
      return yield* serviceRejected(say("services.client-secret-is-sign-in"));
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
      return yield* serviceRejected(why);
    }
  }
  // Accounts signed in with the app used before keep it until they sign in again.
  const registered = callbackUri(yield* publicUrl);
  yield* operatorClients.set(suite, {
    client_id: clientId,
    registered_redirect_uri: registered,
    ...(clientSecret === undefined ? {} : { client_secret: clientSecret }),
    signs_in_at: signsInAt(service.auth),
  });
  return registered;
});

/** What the Accounts page shows of a suite's app. */
const answerFor = Effect.fnUntraced(function* answerFor(suite: string) {
  const state = (yield* clientStates()).find(
    (client) => client.suite === suite
  );
  if (state === undefined) {
    return yield* serviceRejected(
      say("services.no-services", { suite: suiteNameOf({ id: suite }) })
    );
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
  clientId: string,
  registered: string
) {
  const active = yield* redirects;
  const answer: typeof keepClientSecretFn.output.Type = {
    client_id: clientId,
    name: suiteName(service),
    ...active,
    ...recordedRedirect(active.redirect_uri, registered),
    services: [service.id],
    state: "set",
    suite,
  };
  return answer;
});

/** The one refusal a save gives for anything that went wrong while keeping the secret. */
const notKept = () => serviceRejected(say("services.not-kept"));

/** How many fresh names a save tries before it gives up: a taken name is never reused. */
const NAME_TRIES = 3;

/**
 * Reserves a fresh name by binding it to the app and where it signs in, then stores the pasted
 * secret under it: the name, or none when every try found its name bound or held in the store, or
 * the store refused. The value is only ever written under a name this call has just bound, and
 * nothing that was there is touched; a binding left without a value is inert, since nothing reads
 * through a binding no app names.
 */
const storeFresh = Effect.fnUntraced(function* storeFresh(
  app: Effect.Success<ReturnType<typeof appAt>>,
  secret: string
) {
  const store = yield* TokenStore;
  for (let attempt = 0; attempt < NAME_TRIES; attempt += 1) {
    const name = keptName(app.suite);
    // Bound create-only: a name already bound is somebody else's.
    const bound = yield* bindClientSecret(
      name,
      app.suite,
      signsInAt(app.service.auth)
    );
    // Written only where nothing is stored: an item already under the name is left as it is.
    const written =
      bound &&
      (yield* store
        .write(name, Redacted.make(secret), Option.none())
        .pipe(Effect.orElseSucceed(() => false)));
    if (written) {
      return Option.some(name);
    }
  }
  return Option.none<string>();
});

export const keepClientSecretLive = implement(keepClientSecretFn, (input) =>
  Effect.gen(function* keepClientSecretHandler() {
    const log = yield* EvlogLogger;
    const app = yield* appAt(input);
    log.set({ connect: { suite: app.suite } });
    // A state call that fails is a defect in connect's records: said here as the same fixed
    // refusal, never with what the state worker answered.
    const name = yield* storeFresh(app, input.secret).pipe(
      Effect.catchDefect(() => notKept())
    );
    if (Option.isNone(name)) {
      return yield* notKept();
    }
    // The commit point: one write of the app record naming it. Connect deletes nothing here: a
    // secret this save or another displaced or left half made stays in the store, unreferenced,
    // until it is removed there.
    const registered = yield* commitApp(
      app,
      input.client_id,
      `secret://${name.value}`
    ).pipe(Effect.catchDefect(() => notKept()));
    return yield* answerFor(app.suite).pipe(
      Effect.catchCause(() =>
        Effect.logWarning("the app was set; its state could not be read").pipe(
          Effect.andThen(setAnswer(app, input.client_id, registered))
        )
      )
    );
  })
);
