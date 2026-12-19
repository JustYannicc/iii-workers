// The words a worker hands connect's page (a refusal, an asked field's label, another way's label)
// as the person may read them: the worker's own when they say nothing of how the sign-in is built
// or where, and connect's own neutral phrase when they do. Nothing else of a worker's is drawn.
import { say } from "./said.ts";
import type { AskedField, Instead } from "./step-shapes.ts";
import { saidOf } from "./steps-records.ts";
import type { StepService } from "./steps-records.ts";

/**
 * Words that say how a sign-in is built, or a kind of step or id the contract speaks of. A text
 * holding any is said in connect's words, unless the service's own name holds the word (a network
 * called Matrix may say matrix, and a homeserver is its own word).
 */
const BUILT_WORDS = [
  "bridge",
  "bridges",
  "bridgev2",
  "mautrix",
  "matrix",
  "homeserver",
  "worker",
  "workers",
  "worker_steps",
  "provisioning",
  "appservice",
  "user_input",
  "display_and_wait",
  "cookies",
  "webview",
  "sign_in_id",
  "login_id",
  "step_id",
  "flow_id",
] as const;

/** The built words a service's own name allows it to say. */
const OWN_WORDS = {
  matrix: ["matrix", "homeserver"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/**
 * Where something is: a scheme, localhost, an IPv6 address in brackets, an IPv4 address, a host
 * with a port, or any dotted host name ending in a word of two letters or more (example.ch,
 * chat.example.co.uk).
 */
const ADDRESS =
  /:\/\/|\blocalhost\b|\[[0-9a-f]*:[0-9a-f:.]*\]|\b\d{1,3}(?:\.\d{1,3}){3}\b|\b[a-z][a-z0-9.-]*:\d{2,5}\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/iu;

/** Every match of `part` in `text` taken out, whatever its case. */
const without = (text: string, part: string): string => {
  const lower = part.toLowerCase();
  if (lower === "") {
    return text;
  }
  let rest = text;
  let at = rest.toLowerCase().indexOf(lower);
  while (at !== -1) {
    rest = `${rest.slice(0, at)} ${rest.slice(at + lower.length)}`;
    at = rest.toLowerCase().indexOf(lower);
  }
  return rest;
};

const NOT_WORD = /[^a-z0-9_]+/u;

/** The words `text` is made of, in lower case. */
const wordsOf = (text: string): ReadonlySet<string> =>
  new Set(text.toLowerCase().split(NOT_WORD));

/**
 * Whether the person may read a worker's text as it is: it names no address, no built word its
 * service's name does not hold, and not its worker, once the service's own name is taken out (a
 * worker named for its service, signal for Signal, may say Signal).
 */
export const plain = (text: string, service: StepService): boolean => {
  const name = service.name.toLowerCase();
  const allowed = new Set<string>(
    Object.entries(OWN_WORDS).flatMap(([word, words]) =>
      wordsOf(name).has(word) ? words : []
    )
  );
  const rest = without(text, service.name);
  const words = wordsOf(rest);
  return (
    // An address is one whole, so the service's name inside it hides nothing: signal.example.com is one.
    !ADDRESS.test(text) &&
    BUILT_WORDS.every((word) => allowed.has(word) || !words.has(word)) &&
    !rest.toLowerCase().includes(service.worker.toLowerCase())
  );
};

/** A worker's refusal as the page may show it: its own plain words, or connect's. */
export const refusalWords = (why: string, service: StepService): string =>
  plain(why, service) ? why : saidOf("steps.refused", service).text;

/** What a field is asked as when the worker's label cannot be shown, by its kind. */
const FIELD_SAID = {
  code: () => say("steps.field.code"),
  password: () => say("steps.field.password"),
  phone: () => say("steps.field.phone"),
  text: () => say("steps.field.text"),
} as const;

/** The fields a step asks, each labelled in plain words. */
export const fieldsShown = (
  fields: readonly (typeof AskedField.Type)[],
  service: StepService
): readonly (typeof AskedField.Type)[] =>
  fields.map((field) =>
    plain(field.label, service)
      ? field
      : { ...field, label: FIELD_SAID[field.kind]().text }
  );

/** Another way to sign in, its button in plain words. */
export const insteadShown = (
  instead: typeof Instead.Type,
  service: StepService
): typeof Instead.Type =>
  plain(instead.label, service)
    ? instead
    : { ...instead, label: say("steps.instead").text };
