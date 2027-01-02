// What connect says, and only what it says: a failure, a stored reason and a wide event's account
// of what went wrong carry a `Said`, which is only ever rendered from one of connect's phrases (a
// closed table, by id) and typed arguments: a service or suite by its id (`RegisteredName`, said by
// the name or the reason to wait registered under it when rendered),
// a whole number, an OAuth code connect knows, or another phrase. There is no way from a string to
// a `Said`: a service's message, an identity, a label or anything a caller typed cannot reach a
// failure, since no argument can hold it. A `Said` carried as data (a failure's `said`, a stored
// reason) is checked against the table again when it is read, and one that does not fit is said
// as one generic phrase.
import * as Brand from "effect/Brand";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";

import { accountDevicePhrases } from "./phrases/account-device.ts";
import { accountsPhrases } from "./phrases/accounts.ts";
import { amazonSignInPhrases } from "./phrases/amazon-sign-in.ts";
import { amazonSitesPhrases } from "./phrases/amazon-sites.ts";
import { amazonPhrases } from "./phrases/amazon.ts";
import { apiPhrases } from "./phrases/api.ts";
import { authTokenPhrases } from "./phrases/auth-token.ts";
import { checkPhrases } from "./phrases/check.ts";
import { clientSecretsPhrases } from "./phrases/client-secrets.ts";
import { connectingPhrases } from "./phrases/connecting.ts";
import { connectionsListPhrases } from "./phrases/connections-list.ts";
import { credentialsPhrases } from "./phrases/credentials.ts";
import { declaredPhrases } from "./phrases/declared.ts";
import { deviceSignInPhrases } from "./phrases/device-sign-in.ts";
import { discoveredAnswersPhrases } from "./phrases/discovered-answers.ts";
import { discoveredPhrases } from "./phrases/discovered.ts";
import { fileAnswersPhrases } from "./phrases/file-answers.ts";
import { functionsPhrases } from "./phrases/functions.ts";
import { gitRelayPhrases } from "./phrases/git-relay.ts";
import { identityCenterPhrases } from "./phrases/identity-center.ts";
import { importerPhrases } from "./phrases/importer.ts";
import { inputFunctionsPhrases } from "./phrases/input-functions.ts";
import { inputsPhrases } from "./phrases/inputs.ts";
import { keptDeclaredPhrases } from "./phrases/kept-declared.ts";
import { keyBindingsPhrases } from "./phrases/key-bindings.ts";
import { keysPhrases } from "./phrases/keys.ts";
import { kitPhrases } from "./phrases/kit.ts";
import { mcpClientsPhrases } from "./phrases/mcp-clients.ts";
import { mcpServersPhrases } from "./phrases/mcp-servers.ts";
import { mediaPhrases } from "./phrases/media.ts";
import { oauthClientsPhrases } from "./phrases/oauth-clients.ts";
import { oauthPhrases } from "./phrases/oauth.ts";
import { ownerOnlyPhrases } from "./phrases/owner-only.ts";
import { pathTemplatePhrases } from "./phrases/path-template.ts";
import { pinSignInPhrases } from "./phrases/pin-sign-in.ts";
import { reportPhrases } from "./phrases/report.ts";
import { requestHeadersPhrases } from "./phrases/request-headers.ts";
import { secretAnswersPhrases } from "./phrases/secret-answers.ts";
import { serviceOwnersPhrases } from "./phrases/service-owners.ts";
import { servicesPhrases } from "./phrases/services.ts";
import { signInHerePhrases } from "./phrases/sign-in-here.ts";
import { signInPhrases } from "./phrases/sign-in.ts";
import { signedPhrases } from "./phrases/signed.ts";
import { sitesPhrases } from "./phrases/sites.ts";
import { stepsPhrases } from "./phrases/steps.ts";
import { suiteReplacedPhrases } from "./phrases/suite-replaced.ts";
import { testingPhrases } from "./phrases/testing.ts";
import { tokenStorePhrases } from "./phrases/token-store.ts";
import { toolsPhrases } from "./phrases/tools.ts";
import { vaultKeysPhrases } from "./phrases/vault-keys.ts";
import { webAccountsPhrases } from "./phrases/web-accounts.ts";
import { webSessionCustodyPhrases } from "./phrases/web-session-custody.ts";
import { webSignInPhrases } from "./phrases/web-sign-in.ts";
import { NAME_PATTERN } from "./said-spec.ts";
import type { Phrases, SaidArg, Saying } from "./said-spec.ts";

/** What each status means, in connect's words. */
const STATUS = {
  "said.status.400": "did not accept the request",
  "said.status.401": "refused the sign-in",
  "said.status.402": "wants a payment first",
  "said.status.403": "does not allow this",
  "said.status.404": "has nothing there",
  "said.status.405": "does not take this method there",
  "said.status.409": "found it changed meanwhile",
  "said.status.410": "has removed it",
  "said.status.413": "found what was sent too large",
  "said.status.415": "does not take what was sent in that form",
  "said.status.422": "could not process what was sent",
  "said.status.429": "is too busy to answer now",
  "said.status.server": "had trouble answering",
  "said.status.other": "refused the request",
} as const satisfies Phrases<"said">;

/**
 * The OAuth error codes connect knows (RFC 6749, 8628 and what GitHub, Slack and Amazon's device
 * registration send), in its words.
 */
const CODES = {
  "said.code.access_denied": "the person declined",
  "said.code.authorization_pending": "the sign-in is not finished yet",
  "said.code.bad_refresh_token": "the renewal was refused or has run out",
  "said.code.bad_verification_code":
    "the sign-in code was refused or has run out",
  "said.code.expired_token": "the sign-in ran out",
  "said.code.invalid_client": "the app's client was refused",
  "said.code.invalid_code": "the sign-in code was refused or has run out",
  "said.code.invalid_grant":
    "the sign-in or its renewal was refused or has run out",
  "said.code.invalid_refresh_token": "the renewal was refused or has run out",
  "said.code.invalid_request": "the request was not accepted",
  "said.code.invalid_scope": "a permission asked for was refused",
  "said.code.invalidvalue": "a value sent was refused",
  "said.code.redirect_uri_mismatch": "the app refused the redirect URI",
  "said.code.server_error": "the service had trouble",
  "said.code.slow_down": "the service asks to be asked less often",
  "said.code.temporarily_unavailable": "the service is not available right now",
  "said.code.unauthorized": "the sign-in is not accepted yet",
  "said.code.unauthorized_client": "the app may not sign in this way",
  "said.code.unsupported_grant_type": "the service does not sign in this way",
  // Connect's own, for a token answer it cannot use.
  "said.code.no_person_token": "the answer held no token for the person",
  "said.code.unreadable_answer":
    "the token answer could not be read with certainty",
  // What connect says of a code it does not know: one phrase, the code itself never in it.
  "said.code.unknown":
    "the service refused, for a reason connect does not know",
} as const satisfies Phrases<"said">;

/** A kind of failure connect names in its own words: what went wrong, never with whose message. */
const KINDS = {
  "said.kind.timeout": "it did not answer in time",
  "said.kind.transport": "it could not be reached",
  // For a request that may have arrived.
  "said.kind.broken-off": "the connection broke off",
  "said.kind.unreadable": "its answer could not be read",
  "said.kind.redirected": "it sent connect somewhere else",
  "said.kind.other": "it did not answer as expected",
} as const satisfies Phrases<"said">;

const OWN = {
  ...STATUS,
  ...CODES,
  ...KINDS,
  "said.status": "HTTP {{status}}, {{meant}}",
  // Sentences joined into one: always by one space.
  "said.joined": "{{first}} {{rest}}",
  // The same where the first has no full stop.
  "said.then": "{{first}}. {{rest}}",
  "said.nothing": "",
  // A failure connect is handed that carries nothing it can say again as its own.
  "said.generic": "it did not go through, for a reason connect cannot repeat",
  // A reason stored before connect stored phrases: the words are not read back.
  "said.earlier": "unknown earlier failure",
} as const satisfies Phrases<"said">;

/** Every phrase connect says, by id. */
const PHRASES = {
  ...OWN,
  ...accountDevicePhrases,
  ...accountsPhrases,
  ...amazonPhrases,
  ...amazonSignInPhrases,
  ...amazonSitesPhrases,
  ...apiPhrases,
  ...authTokenPhrases,
  ...checkPhrases,
  ...clientSecretsPhrases,
  ...connectingPhrases,
  ...connectionsListPhrases,
  ...credentialsPhrases,
  ...declaredPhrases,
  ...deviceSignInPhrases,
  ...discoveredPhrases,
  ...functionsPhrases,
  ...identityCenterPhrases,
  ...importerPhrases,
  ...inputFunctionsPhrases,
  ...inputsPhrases,
  ...keyBindingsPhrases,
  ...keysPhrases,
  ...kitPhrases,
  ...mcpClientsPhrases,
  ...mcpServersPhrases,
  ...mediaPhrases,
  ...oauthClientsPhrases,
  ...oauthPhrases,
  ...ownerOnlyPhrases,
  ...pathTemplatePhrases,
  ...pinSignInPhrases,
  ...discoveredAnswersPhrases,
  ...keptDeclaredPhrases,
  ...suiteReplacedPhrases,
  ...reportPhrases,
  ...requestHeadersPhrases,
  ...fileAnswersPhrases,
  ...gitRelayPhrases,
  ...secretAnswersPhrases,
  ...serviceOwnersPhrases,
  ...servicesPhrases,
  ...signInPhrases,
  ...signInHerePhrases,
  ...signedPhrases,
  ...sitesPhrases,
  ...stepsPhrases,
  ...vaultKeysPhrases,
  ...webAccountsPhrases,
  ...webSessionCustodyPhrases,
  ...webSignInPhrases,
  ...tokenStorePhrases,
  ...testingPhrases,
  ...toolsPhrases,
} as const;

type Table = typeof PHRASES;

/** The id of one of connect's phrases. */
export type PhraseId = keyof Table;

/**
 * A service or a suite, by its id: made only from a service's description (`nameOf`,
 * `suiteNameOf`), never from a string. It is said by the name the id is registered under now,
 * looked up when the phrase is rendered; an id nothing is registered under is said as
 * `a service`, so a stored or carried phrase can only ever name something really registered.
 */
export type RegisteredName = string & Brand.Brand<"connect/RegisteredName">;

const registeredName = Brand.nominal<RegisteredName>();

/** An OAuth error code connect knows, or `unknown`: made only by `codeOf`. */
export type Code = string & Brand.Brand<"connect/Code">;

const knownCode = Brand.nominal<Code>();

type ArgNames<T extends string> =
  T extends `${string}{{${infer Name}}}${infer Rest}`
    ? Name | ArgNames<Rest>
    : never;

type NameArg =
  | "waiting"
  | "service"
  | "suite"
  | `service${number}`
  | `suite${number}`;
type IntArg = "status" | "count" | "attempt" | `count${number}`;

/** What an argument of a given name holds: its name says which kind. */
type ArgOf<Name extends string> = Name extends NameArg
  ? RegisteredName
  : Name extends IntArg
    ? number
    : Name extends "code"
      ? Code
      : Said;

/** The arguments a phrase takes, by the names its template writes. */
export type ArgsOf<Id extends PhraseId> = {
  readonly [Name in ArgNames<Table[Id]>]: ArgOf<Name>;
};

const RENDERED = Symbol("connect/Said");

/** What connect said: one of its phrases with its arguments. Rendered with `String(said)`. */
export interface Said {
  readonly [RENDERED]: Saying;
  readonly text: string;
  readonly toJSON: () => string;
  readonly toString: () => string;
}

const NAME_ARG = /^(?:(?:service|suite)\d*|waiting)$/u;
const SUITE_ARG = /^suite\d*$/u;

/** A service's or a suite's id, as registration takes it. */
const ID = /^[a-z0-9][a-z0-9-]{0,31}$/u;

/** What an id stands for when nothing is registered under it. */
const UNREGISTERED = "a service";

/** A description, as far as what it is called. */
interface Described {
  readonly connecting?: { readonly not_yet?: string } | undefined;
  readonly id: string;
  readonly name: string;
  readonly suite?: { readonly id: string; readonly name: string } | undefined;
}

/**
 * The names registered now, by id: kept by connect's registry of services (accounts.ts), which
 * tells this module each description it reads, writes or removes, and the whole list whenever it
 * reads it. Empty in any other process, where a name is said as `a service`.
 */
const SERVICE_NAMES = new Map<
  string,
  { name: string; notYet: string | undefined }
>();
const SUITE_NAMES = new Map<string, { name: string; services: Set<string> }>();

/** A registered name as said: the name when it fits what registration takes, else the id. */
const shown = (name: string, id: string) =>
  NAME_PATTERN.test(name) ? name : id;

/** A description connect's registry holds: its name, and its suite's, are said from now on. */
export const knowService = (service: Described) => {
  SERVICE_NAMES.set(service.id, {
    name: shown(service.name, service.id),
    notYet: service.connecting?.not_yet,
  });
  const suiteId = service.suite?.id ?? service.id;
  const suite = SUITE_NAMES.get(suiteId) ?? {
    name: "",
    services: new Set<string>(),
  };
  suite.name = shown(service.suite?.name ?? service.name, suiteId);
  suite.services.add(service.id);
  SUITE_NAMES.set(suiteId, suite);
};

/** A service no longer registered: its name, and its suite's once none of it is, are not said. */
export const forgetService = (id: string) => {
  SERVICE_NAMES.delete(id);
  for (const [suiteId, suite] of SUITE_NAMES) {
    suite.services.delete(id);
    if (suite.services.size === 0) {
      SUITE_NAMES.delete(suiteId);
    }
  }
};

/** The whole registry, as read: exactly these are registered. */
export const knowServices = (all: readonly Described[]) => {
  SERVICE_NAMES.clear();
  SUITE_NAMES.clear();
  for (const service of all) {
    knowService(service);
  }
};

/** What an id given as a name argument is said as now. */
const nameNow = (argName: string, id: string) => {
  const suite = SUITE_NAMES.get(id)?.name;
  // Only the registered description can supply the sentence. The phrase carries its id alone.
  const registered = SERVICE_NAMES.get(id);
  if (argName === "waiting") {
    return registered?.notYet ?? "The service cannot be connected yet.";
  }
  const service = registered?.name;
  const found = SUITE_ARG.test(argName)
    ? (suite ?? service)
    : (service ?? suite);
  return found ?? UNREGISTERED;
};
const INT_ARG = /^(?:status|count|attempt)\d*$/u;

const ARG = /\{\{(?<name>[a-z][a-z0-9]*)\}\}/gu;

/** The template of each phrase, by its id as text. */
const TEMPLATES = new Map<string, string>(
  Record.keys(PHRASES).map((id) => [id, PHRASES[id]])
);

/** The argument names a template writes. */
const namesIn = (template: string): ReadonlySet<string> =>
  new Set([...template.matchAll(ARG)].map((found) => found.groups?.name ?? ""));

const KNOWN_CODES = new Set(
  Record.keys(CODES).map((id) => id.slice("said.code.".length))
);

/** Whether a value fits what an argument of its name may hold. */
const fits = (name: string, value: SaidArg): boolean => {
  if (NAME_ARG.test(name)) {
    return Predicate.isString(value) && ID.test(value);
  }
  if (INT_ARG.test(name)) {
    return Predicate.isNumber(value) && Number.isSafeInteger(value);
  }
  if (name === "code") {
    return Predicate.isString(value) && KNOWN_CODES.has(value);
  }
  return (
    !Predicate.isString(value) &&
    !Predicate.isNumber(value) &&
    checked(value) !== undefined
  );
};

/** A carried phrase, when it is one of connect's with arguments that fit it: else nothing. */
const checked = (saying: Saying): Saying | undefined => {
  const template = TEMPLATES.get(saying.id);
  if (template === undefined) {
    return undefined;
  }
  const names = namesIn(template);
  const given = Object.entries(saying.args);
  const fit =
    given.length === names.size &&
    given.every(([name, value]) => names.has(name) && fits(name, value));
  return fit ? saying : undefined;
};

const render = (saying: Saying, names = nameNow): string =>
  (TEMPLATES.get(saying.id) ?? "").replaceAll(ARG, (_whole, name: string) => {
    const value = saying.args[name];
    if (value === undefined) {
      return "";
    }
    if (Predicate.isString(value)) {
      return NAME_ARG.test(name) ? names(name, value) : value;
    }
    return Predicate.isNumber(value) ? `${value}` : render(value, names);
  });

const GENERIC: Saying = { args: {}, id: "said.generic" };

/** A `Said` of a phrase that fits connect's table; any other, as the generic phrase. */
const make = (saying: Saying): Said => {
  const fit = checked(saying) ?? GENERIC;
  const text = render(fit);
  return {
    [RENDERED]: fit,
    text,
    toJSON: () => text,
    toString: () => text,
  };
};

const argOf = (value: Said | number | string): SaidArg => {
  if (Predicate.isNumber(value)) {
    return Math.trunc(value);
  }
  return Predicate.isString(value) ? value : value[RENDERED];
};

const sayAny = (
  id: string,
  given: Readonly<Record<string, Said | number | string>>
): Said =>
  make({
    args: Object.fromEntries(
      Object.entries(given).map(([name, value]) => [name, argOf(value)])
    ),
    id,
  });

/**
 * One of connect's phrases with its arguments. The only way to a `Said`: every argument is a
 * registered name, a whole number, a known code or another `Said`. A value that does not fit at
 * run time (a name registered before whyNot held names) makes it the generic phrase.
 */
export const say = <Id extends PhraseId>(
  id: Id,
  ...rest: [ArgNames<Table[Id]>] extends [never] ? [] : [args: ArgsOf<Id>]
): Said => sayAny(id, rest[0] ?? {});

/** The phrase and arguments a `Said` was rendered from, to carry or store. */
export const sayingOf = (said: Said): Saying => said[RENDERED];

/** A carried or stored phrase, said again from connect's table; one that does not fit, generically. */
export const fromSaying = (saying: Saying | undefined): Said =>
  make(saying ?? GENERIC);

// A refused description may have proposed names and suite ids. Keep neither, even in
// a nested phrase. The placeholder is a valid argument but never looked up as a name.
const withoutNames = ({ id, args }: Saying): Saying => ({
  args: Object.fromEntries(
    Object.entries(args).map(([name, value]) => {
      if (NAME_ARG.test(name)) {
        return [name, "service"];
      }
      return [
        name,
        Predicate.isString(value) || Predicate.isNumber(value)
          ? value
          : withoutNames(value),
      ];
    })
  ),
  id,
});

/** A refusal to store or show, always rendered from the table, without any registered name. */
export const anonymousReason = (saying: Saying) => {
  const phrase = withoutNames(checked(saying) ?? GENERIC);
  return { phrase, said: render(phrase, () => UNREGISTERED) };
};

/** Whether a carried or stored phrase is one of connect's, with arguments that fit it. */
export const fitsTable = (saying: Saying): boolean =>
  checked(saying) !== undefined;

/** What a stored reason written before phrases reads back as. */
export const EARLIER: Saying = { args: {}, id: "said.earlier" };

/** A service, by its id: said by the name it is registered under when the phrase is rendered. */
export const nameOf = (service: { readonly id: string }): RegisteredName =>
  registeredName(service.id);

/** The sign-in a service belongs to, by its id: its suite's, or its own. */
export const suiteNameOf = (service: {
  readonly id: string;
  readonly suite?: { readonly id: string } | undefined;
}): RegisteredName => registeredName(service.suite?.id ?? service.id);

/** Sentences joined into one, by one space. */
export const joined = (sentences: readonly Said[]): Said => {
  const [first, ...rest] = sentences;
  if (first === undefined) {
    return say("said.nothing");
  }
  return rest.length === 0
    ? first
    : say("said.joined", { first, rest: joined(rest) });
};

/** What a status means, in connect's words: `has nothing there`. */
export const statusMeant = (status: number): Said => {
  const id = `said.status.${status}`;
  if (TEMPLATES.has(id)) {
    return sayAny(id, {});
  }
  return say(status >= 500 ? "said.status.server" : "said.status.other");
};

/** A status with what it means: `HTTP 404, has nothing there`. */
export const statusSaid = (status: number): Said =>
  say("said.status", { meant: statusMeant(status), status });

/**
 * A service's error code as connect keeps it: one of the codes it knows, else `unknown`. Logic may
 * branch on it; a code connect does not know is never kept, shown or logged.
 */
export const codeOf = (raw: string | undefined): Code => {
  const code = raw?.trim().toLowerCase() ?? "";
  return knownCode(KNOWN_CODES.has(code) ? code : "unknown");
};

/** A code in connect's words; one it does not know, in one phrase that names no code. */
export const codeSaid = (code: Code): Said => sayAny(`said.code.${code}`, {});

/** A kind of failure in connect's words; any other, as one generic phrase. */
export const kindSaid = (kind: string): Said => {
  const id = `said.kind.${kind}`;
  return TEMPLATES.has(id) ? sayAny(id, {}) : say("said.kind.other");
};
