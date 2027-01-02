// Services and the OAuth apps they sign in with: a service worker registers its description, and
// whoever runs the engine gives connect an app for a suite that cannot register one itself.
import { Effect, Option, Schema } from "effect";
import { callerName, EvlogLogger, implement } from "iii-effect";

import { usedBesides } from "./accounts-for.ts";
import {
  accountsAndNames,
  accountOrder,
  membersOf,
  onOf,
  publicUrl,
  services,
  signInUrl,
  suiteName,
  suiteOf,
  takesOf,
} from "./accounts.ts";
import { publicHost, safeAddress } from "./addresses.ts";
import { agreed } from "./agreed.ts";
import { whyNotAmazon } from "./amazon-sites.ts";
import { apartOf, appSuite } from "./apart.ts";
import { GOOGLE_APP_FROM } from "./callback-words.ts";
import { callbackUri } from "./callback.ts";
import { whyNotConnecting, whyNotEndsEarly } from "./connecting.ts";
import {
  isAmazon,
  isCenter,
  isGitHubCli,
  isPin,
  isStepsDescription,
  listServices,
  registerService,
  ServiceId,
  MOST_KEY_FIELDS,
  readByOwner,
} from "./contracts.ts";
import type { KeyField, Service } from "./contracts.ts";
import {
  acceptedFor,
  Declaring,
  suiteRefused,
  inFile,
  declaredFor,
} from "./declared-entries.ts";
import { closedSuite } from "./declared-gate.ts";
import {
  declaredRow,
  heldRow,
  nameRunning,
  ownerState,
} from "./declared-rows.ts";
import { groupsIn } from "./discovered-bounds.ts";
import { serviceRejected } from "./failures.ts";
import { whyNotFiles } from "./file-answers.ts";
import { askedScopes } from "./grant.ts";
import { whyNotInputs } from "./inputs.ts";
import { whyNotKept } from "./kept-declared.ts";
import { savedKeyName, savedKeyUsable } from "./key-bindings.ts";
import { whyNotMediaOrigins } from "./media.ts";
import { newAppUrl } from "./new-app-link.ts";
import { Operator } from "./operator.ts";
import { freeName } from "./own-label.ts";
import {
  coveredAnywhere,
  isOwnId,
  seeingOwn,
  takesOwn,
  toolsWorkerOf,
} from "./own-services.ts";
import { sendersBeside } from "./owner-only.ts";
import { checkCosts, launchCheckOf } from "./proof.ts";
import {
  isPage,
  noteRegistration,
  refusedForPage,
} from "./refused-registrations.ts";
import { registering } from "./registering.ts";
import { asksBeforeOff } from "./removal-asked.ts";
import { whyNotHeaderLists } from "./request-headers.ts";
import { NAME_PATTERN } from "./said-spec.ts";
import { nameOf, say, suiteNameOf } from "./said.ts";
import type { Said } from "./said.ts";
import {
  keepSecretAnswers,
  whyDropsSecretAnswers,
} from "./secret-answers-kept.ts";
import { areSecretEntries, isSecretPath } from "./secret-answers.ts";
import { SelfFetch } from "./self-fetch.ts";
import { choiceShown, whyNotWords } from "./service-choice.ts";
import {
  claim,
  listedServices,
  PinnedOwners,
  storedOwners,
  workersNow,
  servesSite,
} from "./service-owners.ts";
import { whyNotSigned } from "./signed.ts";
import { fetchRegisteredIcon } from "./site-icon-store.ts";
import { atSite, sampleRegion, whyNotSite } from "./sites.ts";
import { registerSteps, whyStepsHold } from "./steps-register.ts";
import {
  sameCredential,
  madeWithOf,
  markReplaced,
  rememberMadeWith,
  replaceableMembers,
  replaceMembers,
  signsInAlike,
} from "./suite-replaced.ts";
import { addedBy, knownAmong } from "./suite-workers.ts";
import type { Known } from "./suite-workers.ts";
import { keyName, TokenStore } from "./token-store.ts";
import { whyNotTools } from "./tool-rules.ts";
import { productHost, whyNotVendor } from "./vendor-sites.ts";
import { isWebSession } from "./web-accounts.ts";
import { withingsProfile } from "./withings-oauth.ts";
import { whyNotOwnRead, workingWithout } from "./without-account.ts";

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

const validIssuers = (issuer: NonNullable<Service["identity"]>["issuer"]) => {
  const values = [issuer ?? []].flat();
  return (
    values.length > 0 &&
    values.every((value) => value.trim() !== "" && !value.includes("{site}"))
  );
};

const whyNotIdToken = (
  { auth }: Service,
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
    !validIssuers(identity.issuer) ||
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
  if (identity.from === "withings") {
    return withingsProfile(service)
      ? undefined
      : say("services.withings-description");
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

/** Whether a path is a whole one under the service's address, with nothing to fill in and no query. */
const isPlainPath = (path: string) =>
  path.startsWith("/") && !path.startsWith("//") && !/[?#\\{}]/u.test(path);

/** Why the small read that proves an account cannot be taken, if it cannot. */
const whyNotCheck = ({ api }: Service): Said | undefined => {
  const { check } = api;
  if (check === undefined) {
    return undefined;
  }
  const { path } = check;
  return isPlainPath(path) &&
    (check.body === undefined || check.method === "POST") &&
    // A refusal's status proves nothing without what the body says, and never one of a credential.
    (check.status === undefined ||
      (check.accepted !== undefined &&
        ![401, 402, 403, 429].includes(check.status))) &&
    !isSecretPath(api.secret_answers, path)
    ? undefined
    : say("services.api-check");
};

/** Why what a description says of its API's switch cannot be taken, if it cannot. */
const whyNotSwitch = ({ api, errors }: Service): Said | undefined => {
  if (api.switch === undefined) {
    return undefined;
  }
  const { name, off, page, read } = api.switch;
  return /^[a-z0-9][a-z0-9.-]{0,99}$/u.test(name) &&
    off.length > 0 &&
    off.every((code) => errors?.codes.includes(code) === true) &&
    isPlainPath(read.path) &&
    !isSecretPath(api.secret_answers, read.path) &&
    page.includes("{apis}") &&
    safeAddress(page)
    ? undefined
    : say("services.api-switch");
};

/** Why a key's placement cannot be taken, if it cannot. */
const whyNotKey = (
  auth: Extract<Service["auth"], { type: "api_key" }>
): Said | undefined => {
  if (auth.in === "basic") {
    if (launchCheckOf({ auth }) !== undefined) {
      return say("services.browser-key-basic");
    }
    return auth.name === undefined ? undefined : say("services.basic-no-name");
  }
  if (auth.user_is_secret !== undefined) {
    return say("services.user-secret-basic");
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
        inputs: api.inputs.map(({ fills, max_bytes: _most, ...input }) => {
          const does = [...new Set(fills.flatMap(({ doing }) => doing ?? []))];
          return does.length === 0 ? input : { ...input, does };
        }),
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
  key_user?: string;
  read_by_owner?: string;
}

/** What the page asks for a service whose address is each account's own: the site, and its region. */
interface SiteShown {
  site?: string;
  site_example?: string;
  site_kind?: NonNullable<Service["site"]>["kind"];
  site_options?: NonNullable<NonNullable<Service["site"]>["options"]>;
  site_region?: string;
}

const siteOf = ({ site }: Service): SiteShown => {
  if (site === undefined) {
    return {};
  }
  const fields: SiteShown = {
    site: site.name,
    site_example: site.example,
    site_kind: site.kind,
  };
  if (site.options !== undefined) {
    fields.site_options = site.options;
  }
  if (site.region !== undefined) {
    fields.site_region = site.region;
  }
  return fields;
};

/** For an Amazon device sign-in: whose account the page's button signs in with. */
const signInWithOf = (service: Service): { readonly sign_in_with?: string } =>
  service.auth.type === "amazon_device" ? { sign_in_with: "Amazon" } : {};

/** What a sign-in with gh means: iii acts as the person, and Remove ends it (github-tokens.ts). */
const gitHubCliOf = (
  service: Service
): {
  readonly acts_as_person?: { readonly deletes_repositories: boolean };
  readonly removal_ends_sign_in?: true;
} =>
  isGitHubCli(service)
    ? {
        acts_as_person: {
          deletes_repositories: askedScopes(service.auth).includes(
            "delete_repo"
          ),
        },
        removal_ends_sign_in: true,
      }
    : {};

/** Whether using a key of the service shows that it works. */
const shownByUse = ({ api }: Service): { readonly shown_by_use?: true } =>
  api.key_check === undefined ? {} : { shown_by_use: true };

/** What checking an account costs its person: one check stands for the whole suite. */
const costOf = (
  service: Service,
  known: readonly Service[]
): { readonly check_costs?: string } => {
  const suite = suiteOf(service);
  const costs = checkCosts(known.filter((each) => suiteOf(each) === suite));
  return costs === undefined ? {} : { check_costs: costs };
};

const askedOf = (
  service: Service,
  known: readonly Service[]
): { readonly asks_before_off?: true } =>
  asksBeforeOff(service, known) ? { asks_before_off: true } : {};

/** Whether Connections shows this sign-in's code in its dialog (connect::accounts::code-sign-in). */
const byCodeOf = (service: Service): { readonly sign_in_by_code?: true } =>
  isCenter(service) ||
  isPin(service) ||
  isAmazon(service) ||
  isGitHubCli(service)
    ? { sign_in_by_code: true }
    : {};

const keyOf = (service: Service, owner: string | undefined) => {
  const { auth } = service;
  const shown: KeyShown = {};
  // A client is linked like a key: its id as the account's user, its secret as the key.
  if (auth.type === "client_credentials") {
    shown.key_labels = { key: "Client secret", user: "Client ID" };
  }
  // Sent as basic auth, a key is nothing without the user it belongs to.
  if (auth.type === "api_key" && auth.in === "basic") {
    shown.key_user = "Email address";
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

const whyNotErrors = ({
  errors,
  refused_fields: fields,
}: Service): Said | undefined => {
  if (fields !== undefined && !fields.startsWith("/")) {
    return say("services.refused-fields");
  }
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

/** Why `auth.ends` cannot be taken: a plain path under the API, and one plain field of its answer. */
const PLAIN_FIELD = /^[A-Za-z0-9_-]{1,64}$/u;
const PLAIN_PATH = /^(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9._~-]+)+$/u;
const whyNotKeyEnds = ({ api, auth, identity }: Service): Said | undefined => {
  if (
    auth.type !== "api_key" ||
    (auth.ends === undefined && auth.renews === undefined)
  ) {
    return undefined;
  }
  const { ends, renews } = auth;
  const fields = [ends?.field, renews?.began, renews?.ends];
  const paths = [ends?.path, renews?.path, renews?.says];
  // Without an identity request, a refusal there would stand for a refused key. What is renewed is
  // known by its end.
  return identity !== undefined &&
    ends !== undefined &&
    // Its requests run while the account is held, as what settles a capture does.
    (renews === undefined ||
      (NAME_PATTERN.test(renews.name) &&
        api.captures === undefined &&
        // Neither a user beside the key nor a worker that holds it itself can follow a renewal.
        auth.in !== "basic" &&
        auth.read_by === undefined)) &&
    fields.every((field) => field === undefined || PLAIN_FIELD.test(field)) &&
    paths.every((path) => path === undefined || PLAIN_PATH.test(path))
    ? undefined
    : say("services.key-ends");
};

/** Why `auth.renewal_refused` cannot be taken: one field at the top, and values that can match. */
const whyNotRenewalRefused = ({ auth }: Service): Said | undefined => {
  const refused = auth.type === "oauth2" ? auth.renewal_refused : undefined;
  return refused === undefined ||
    (/^[A-Za-z0-9_-]{1,64}$/u.test(refused.field) &&
      refused.values.length > 0 &&
      refused.values.length <= 32 &&
      refused.values.every((value) => REFUSAL_VALUE.test(value)))
    ? undefined
    : say("services.renewal-refused");
};

/** Why `api.secret_answers` cannot be taken: each entry a path that selects some endpoints. */
const whyNotSecretAnswers = ({ api }: Service): Said | undefined =>
  areSecretEntries(api.secret_answers ?? [])
    ? undefined
    : say("services.secret-answers");

/** Why one of a description's parts cannot be taken: headers, signing, devices, inputs, keys, errors. */
const whyNotParts = (service: Service): Said | undefined =>
  whyNotVendor(service) ??
  whyNotSecretAnswers(service) ??
  whyNotFiles(service) ??
  whyNotMediaOrigins(service) ??
  whyNotHeaders(service) ??
  whyNotHeaderLists(service) ??
  whyNotSigned(service) ??
  whyNotDevice(service) ??
  whyNotDiscoveredPinOrInputs(service) ??
  whyNotKeyFieldsOrConnecting(service) ??
  whyNotErrors(service) ??
  whyNotTokenRefused(service) ??
  whyNotKeyEnds(service) ??
  whyNotRenewalRefused(service) ??
  whyNotCheck(service) ??
  whyNotSwitch(service) ??
  whyNotEndsEarly(service) ??
  whyNotTools(service) ??
  whyNotWords(service);

/** Why a service's description cannot be taken, if it cannot. */
export const whyNot = (given: Service): Said | undefined => {
  // A name connect may put into its own words: so it is held to plain characters, here.
  if (!NAME_PATTERN.test(given.name)) {
    return say("services.bad-name");
  }
  if (given.suite !== undefined && !NAME_PATTERN.test(given.suite.name)) {
    return say("services.bad-suite-name");
  }
  if (takesOwn(given)) {
    return say("services.own");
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
  const alone = others.find(
    ({ connecting }) => connecting?.without !== undefined
  );
  if (alone !== undefined) {
    return say("connecting.without-joined", {
      service: nameOf(service),
      service2: nameOf(alone),
    });
  }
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
    suiteOf(other) !== suite &&
    // Stored from before its suite was kept apart: its own worker is about to register it anew.
    (apartOf(suite) === undefined || suiteOf(other) !== appSuite(suite))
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
  // A suite kept apart signs in through another's app, in one press with it: at the same addresses
  // with the same app. How the page asks may differ while their workers are updated in turn.
  const together = (yield* services.list).filter(
    (member) =>
      suiteOf(member) !== suite && appSuite(suiteOf(member)) === appSuite(suite)
  );
  const differs =
    others.find((member) => !signsInAlike(member, service)) ??
    together.find((member) => !sameCredential(member, service));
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
  const caller = yield* callerName;
  const reader = (yield* PinnedOwners)[service.id] ?? service.id;
  // A worker's name: the id, or the one whoever runs the engine pinned for it.
  return caller === reader
    ? undefined
    : say("services.owner-read-worker", { service: nameOf(service) });
});

/** Why a description of tools a sign-in for agents covers cannot come from this caller, if it cannot. */
const whyNotToolsFrom = Effect.fnUntraced(function* whyNotToolsFrom(
  service: Service
) {
  const worker = yield* toolsWorkerOf(service);
  if (worker === undefined) {
    return;
  }
  const caller = (yield* Declaring)
    ? (yield* declaredFor(service.id))?.owner
    : yield* callerName;
  if (caller === undefined) {
    // A hiccup and no refusal, as for a closed suite above: its kit tries again.
    return yield* Effect.die(
      new Error("connect could not tell which worker registers this service")
    );
  }
  // The worker of the product, or the one whoever runs the engine pinned in its place.
  return service.id === worker &&
    caller === ((yield* PinnedOwners)[service.id] ?? worker)
    ? undefined
    : say("services.agent-tools-worker", { service: nameOf(service) });
});

/** Why this caller cannot register the service as it is described, if it cannot: the first reason. */
const whyNotFrom = Effect.fnUntraced(function* whyNotFrom(service: Service) {
  return (
    (readByOwner(service) ? yield* whyNotOwnerRead(service) : undefined) ??
    (yield* whyNotToolsFrom(service)) ??
    (yield* whyNotOwnRead(service))
  );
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
    if (isGitHubCli(service) && !(yield* Declaring)) {
      return yield* serviceRejected(
        say("services.github-cli-declared", { service: nameOf(service) })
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
    const notFromHere = yield* whyNotFrom(service);
    if (notFromHere !== undefined) {
      return yield* serviceRejected(notFromHere);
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
const ownedBy = (service: Service, owners: ReadonlyMap<string, string>) => {
  const owner = owners.get(service.id);
  return owner === undefined ? {} : { owner, ...productHost(service) };
};

/** The name the page gives another account, where one it cannot see is taken. */
const nextAccountOf = (
  suite: string,
  records: readonly { readonly account: string; readonly service: string }[],
  taken: ReadonlyMap<string, readonly string[]>
): { next_account?: string } => {
  const shown = records.flatMap(({ account, service }) =>
    service === suite ? [account] : []
  );
  const next = freeName(taken.get(suite) ?? []);
  return next === freeName(shown) ? {} : { next_account: next };
};

/** Who added it to a suite that is not theirs, for one that starts unticked for it. */
const addedByOf = (service: Service, known: Known) => {
  const by = addedBy(service, known);
  return by === undefined ? {} : { added_by: by };
};

const withoutOf = <A>(without: A | undefined): { without?: A } =>
  without === undefined ? {} : { without };

const alsoSentBy = (workers: readonly string[] | undefined) =>
  workers === undefined ? {} : { also_sent_by: workers };

/** The services whose accounts this one's functions use too, from who uses each one's. */
const accountsInOf = (
  id: string,
  users: ReadonlyMap<string, readonly string[]>
): { accounts_in?: readonly string[] } => {
  const kept = [...users].flatMap(([other, using]) =>
    using.includes(id) ? [other] : []
  );
  return kept.length === 0 ? {} : { accounts_in: kept };
};

/** A declared service's row, when it is one. */
const declaredOf = <A>(row: A | undefined): { declared?: A } =>
  row === undefined ? {} : { declared: row };

/** A description's words, with today's on where Google's app is made: an older worker's lack some. */
const saysWhereAppIsMade = (service: Service): Service["connecting"] =>
  appSuite(suiteOf(service)) === "google" && takesOf(service) === "sign_in"
    ? {
        ...service.connecting,
        app_from: { ...service.connecting?.app_from, ...GOOGLE_APP_FROM },
      }
    : service.connecting;

/** Where the app of a service's suite is registered, as the page shows it: only what all of them say. */
export const appFromOf = Effect.fnUntraced(function* appFromOf(
  service: Service
) {
  const suite = suiteOf(service);
  const known = yield* services.list;
  return agreed(
    known
      .filter((each) => suiteOf(each) === suite)
      .map((each) => saysWhereAppIsMade(each)?.app_from)
  );
});

/**
 * With the address of a new app's page finished: one app serves its suite and those kept apart from
 * it, so it is made with the scopes of every service of theirs.
 */
const appFromShown = (
  service: Service,
  { app_from: from, ...rest }: NonNullable<Service["connecting"]>,
  known: readonly Service[],
  base: string
) => {
  if (from === undefined) {
    return rest;
  }
  const { new_app: link, ...place } = from;
  if (link === undefined || service.auth.type !== "oauth2") {
    return { ...rest, app_from: place };
  }
  const scopes = known
    .filter((other) => appSuite(suiteOf(other)) === appSuite(suiteOf(service)))
    .flatMap(({ auth }) => (auth.type === "oauth2" ? askedScopes(auth) : []));
  return {
    ...rest,
    app_from: {
      ...place,
      new_url: newAppUrl(link, {
        redirectUri: callbackUri(base),
        scopes: [...new Set(scopes)],
        separator: service.auth.scope_separator ?? " ",
      }),
    },
  };
};

/**
 * What the page tells a person about connecting a service, with `part_of` kept only when that
 * service is the same worker's: another worker cannot draw its service on someone else's row.
 */
const connectingOf = (
  service: Service,
  owners: ReadonlyMap<string, string>,
  known: readonly Service[],
  base: string
) => {
  const described = saysWhereAppIsMade(service);
  if (described === undefined) {
    return {};
  }
  const connecting = appFromShown(service, described, known, base);
  // What works without an account is told apart, to connect's own page alone.
  const { part_of: parent, without: _without, ...rest } = connecting;
  const owner = owners.get(service.id);
  return parent !== undefined &&
    owner !== undefined &&
    owners.get(parent) === owner
    ? { connecting: { ...rest, part_of: parent } }
    : { connecting: rest };
};

// A successful retry replaces a refusal with a service. Read both under the same lock,
// then look up the owners, so a new description cannot appear before its owner.
const registrations = Effect.gen(function* registrations() {
  const asked = yield* isPage;
  const [descriptions, refusals] = yield* Effect.all(
    [asked ? seeingOwn(services.list) : services.list, refusedForPage(asked)],
    { concurrency: "unbounded" }
  ).pipe(registering);
  const recorded = yield* storedOwners;
  return { asked, descriptions, refusals, recorded };
});

/** A saved key is offered only if the suite can connect it without another paste. */
const savedKeys = Effect.fnUntraced(function* savedKeys(
  known: readonly Service[],
  records: readonly { readonly service: string }[]
) {
  const store = yield* TokenStore;
  const unconnected = known.filter(
    (service) =>
      service.auth.type === "api_key" &&
      !records.some((record) => record.service === suiteOf(service))
  );
  const saved = yield* Effect.filter(
    unconnected,
    (service) =>
      store.readersOf(savedKeyName(service.id)).pipe(
        Effect.map(Option.isSome),
        Effect.orElseSucceed(() => false)
      ),
    { concurrency: 8 }
  );
  return new Map(
    saved.map((service) => {
      const ownerOnly = known.some(
        (member) => suiteOf(member) === suiteOf(service) && readByOwner(member)
      );
      return [
        service.id,
        savedKeyUsable(service, known) && !ownerOnly,
      ] as const;
    })
  );
});

const declarationsFor = (
  declared: readonly Service[],
  recorded: ReadonlyMap<string, string>,
  workers: Effect.Success<typeof workersNow>,
  delivery: boolean
) =>
  Effect.forEach(
    declared,
    (service) =>
      Effect.gen(function* declaration() {
        const accepted = yield* acceptedFor(service.id);
        // Refused, or declared before a file that did not read: kept, and said so.
        const row =
          accepted === undefined
            ? heldRow(nameRunning(recorded.get(service.id), workers))
            : yield* declaredRow(
                service,
                accepted,
                ownerState(accepted, workers),
                delivery
              );
        return [service.id, row] as const;
      }),
    { concurrency: 8 }
  );

export const listServicesLive = implement(
  listServices,
  ({ delivery, fresh = false }) =>
    Effect.gen(function* listServicesHandler() {
      const [
        base,
        { records: accounts, taken },
        { asked, descriptions, refusals, recorded },
        workers,
        off,
      ] = yield* Effect.all(
        [
          publicUrl,
          accountsAndNames,
          registrations,
          workersNow,
          SelfFetch.use((self) => self.last),
        ],
        { concurrency: "unbounded" }
      );
      const records = accounts.toSorted(accountOrder);
      const {
        offered: known,
        unserved: stopped,
        declared,
      } = yield* listedServices(descriptions, {
        records,
        workers,
        stored: recorded,
      });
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
      const together = yield* knownAmong(known, { stored: recorded, declared });
      const { owners } = together;
      const [senders, saved, declarations, without] = yield* Effect.all(
        [
          Effect.forEach(
            known,
            (service) =>
              sendersBeside(service).pipe(
                Effect.map((listed) =>
                  listed.length === 0 ? [] : [[service.id, listed] as const]
                )
              ),
            { concurrency: 8 }
          ),
          delivery === false
            ? Effect.succeed(new Map<string, boolean>())
            : savedKeys(known, records),
          declarationsFor(
            known.filter(({ id }) => declared.has(id)),
            recorded,
            workers,
            delivery !== false
          ),
          asked
            ? workingWithout(known, owners, fresh)
            : Effect.succeed(new Map<string, never>()),
        ],
        { concurrency: "unbounded" }
      );
      const beside = new Map(senders.flat());
      const users = yield* usedBesides(known, { owners, beside });
      const declaredRows = new Map(declarations);
      // The workers a row may name: none for a declared service.
      const named = new Map(
        [...owners].filter(([id]) => !declaredRows.has(id))
      );
      // Only where connect's own service is listed: to whoever may know of it.
      const forAgents = new Set(
        known.some(({ id }) => isOwnId(id))
          ? (yield* coveredAnywhere(known)).map(({ id }) => id)
          : []
      );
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
            ...byCodeOf(service),
            ...gitHubCliOf(service),
            ...choiceShown(
              service,
              known.some(
                (other) =>
                  other.id !== service.id && suiteOf(other) === suiteOf(service)
              )
            ),
            ...inputsOf(service),
            ...(forAgents.has(service.id)
              ? { agent_tools: true as const }
              : undefined),
            // A declared row names no worker: not its owner, nor the one that reads its key.
            ...keyOf(service, named.get(service.id)),
            ...connectingOf(service, owners, known, base),
            ...withoutOf(without.get(service.id)),
            ...ownedBy(service, named),
            ...addedByOf(service, together),
            ...alsoSentBy(beside.get(service.id)),
            ...accountsInOf(service.id, users),
            ...declaredOf(declaredRows.get(service.id)),
            ...savedKeyOf(service.id, saved),
            ...shownByUse(service),
            ...costOf(service, known),
            ...nextAccountOf(suiteOf(service), records, taken),
            ...askedOf(service, known),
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
