// Which requests' answers hold key material, by the paths a description names in
// `api.secret_answers`: those go through `connect::request-secret`, which no observer sees, and
// `connect::request` refuses them. An entry names its endpoints as a withhold entry's path does:
// every path that starts with its segments, `*` standing for any one segment.
//
// Connect judges the path it sends, after params fill it in, as a service might read it: each
// segment decoded, in any case and without `;` parameters, and also with an encoded slash or
// backslash read as a separator (a `{name}` value `B0/licenserequest` goes out as one segment,
// `B0%2Flicenserequest`, which a server that decodes it routes to the licence). A path matches when
// any of those readings does, so `connect::request` refuses whatever a service might read as a
// secret answer. The kit only has a worker's template, and judges that: a placeholder segment
// (`{asin}`, `{name*}`, `{+raw}`) stands for one segment, matched only by `*`. Where the two
// disagree, connect refuses, and nothing is sent. No Node here: the kit loads it in a page too.
import type { Service } from "./contracts.ts";
import { decoded, fillPath } from "./path-template.ts";
import { nameOf, say } from "./said.ts";
import type { Said } from "./said.ts";

/**
 * Why a worker may not ask connect::request-secret: its own SDK copies every function's answer into
 * the engine's traces while payloads are on. A fixed sentence, the defect the kit and
 * connect/testing die with before anything is sent.
 */
export const PAYLOADS_ON =
  'connect::request-secret refused before sending: this worker keeps function payloads in traces, which would copy the key material into them. Make import "iii-effect/private"; the first line of its src/index.ts.';

/** A placeholder base for reading a path, never fetched. */
// check-public: allow-next-line a placeholder base, never fetched
const BASE = "http://path.invalid";

const PARAMETERS = /;.*$/u;
const SEPARATOR = /[/\\]/u;
/** A slash or backslash encoded once (`%2F`) or twice (`%252F`), in any case. */
const ENCODED_SEPARATOR = /%(?:25)?(?:2f|5c)/giu;
/** A file extension at the end of a path, such as .json, which a server may ignore. */
const EXTENSION = /\.[a-z0-9]+$/iu;
/** A segment of a template holding a placeholder. */
const BRACE = /[{}]/u;
/** The most entries a description may name, and the longest. */
const MOST_ENTRIES = 32;
const LONGEST_ENTRY = 256;

/** A segment as a service may read it: decoded, any case, without its parameters. */
const loose = (segment: string): string =>
  decoded(segment).replace(PARAMETERS, "").toLowerCase();

/** Segments with dot segments resolved, as a URL resolves them. */
const resolved = (parts: readonly string[]): string[] => {
  const kept: string[] = [];
  for (const part of parts) {
    if (part === "..") {
      kept.pop();
    } else if (part !== "" && part !== ".") {
      kept.push(part);
    }
  }
  return kept;
};

/** The same segments with the last one's file extension left out, as a server may route it. */
const withoutExtension = (parts: readonly string[]): string[] => {
  const last = parts.at(-1);
  return last === undefined
    ? [...parts]
    : [...parts.slice(0, -1), last.replace(EXTENSION, "")];
};

/** The ways a service might read the path a request goes to. */
const readings = (path: string): string[][] => {
  // As the request URL is built from it: dot segments resolved, query and fragment left out.
  const sent = new URL(path, BASE).pathname;
  const read = [
    // Each segment decoded, an encoded slash staying inside its segment.
    resolved(sent.split("/")).map(loose),
    // An encoded slash or backslash, once or twice, read as a separator, and the dot segments
    // that makes resolved again.
    resolved(
      sent.replaceAll(ENCODED_SEPARATOR, "/").split(SEPARATOR).map(decoded)
    ).map(loose),
  ];
  // Each also without a file extension on its last segment (`licenserequest.json`).
  return [...read, ...read.map(withoutExtension)];
};

const wantedOf = (entry: string): string[] =>
  entry
    .split("/")
    .filter((part) => part !== "")
    .map((part) => part.toLowerCase());

/** Whether an entry, as its segments, names a path read as these segments. */
const covers = (wanted: readonly string[], asked: readonly string[]): boolean =>
  asked.length >= wanted.length &&
  wanted.every((part, at) => part === "*" || part === asked[at]);

/** Whether the path a request is sent to, filled in, is one whose answer holds key material. */
export const isSecretPath = (
  entries: readonly string[] | undefined,
  path: string
): boolean => {
  if (entries === undefined || entries.length === 0) {
    return false;
  }
  const wanted = entries.map(wantedOf);
  return readings(path).some((asked) =>
    wanted.some((entry) => covers(entry, asked))
  );
};

/** A segment holding a placeholder: matched by `*` alone. */
const PLACEHOLDER_SEGMENT = "\u0000";

/**
 * Whether a request as a worker writes it is one for `connect::request-secret`: a plain path is
 * judged as connect judges it, a template by its segments, a placeholder segment being one.
 */
export const asksSecret = (
  service: Service,
  path: string,
  /** Whether `path` is a template its params fill in. */
  templated: boolean
): boolean => {
  const entries = service.api.secret_answers;
  if (entries === undefined) {
    return false;
  }
  if (!templated) {
    return isSecretPath(entries, path);
  }
  const asked = path
    .split("/")
    .filter((part) => part !== "")
    .map((part) => (BRACE.test(part) ? PLACEHOLDER_SEGMENT : loose(part)));
  return entries.some((entry) => covers(wantedOf(entry), asked));
};

/**
 * Whether an entry of `api.secret_answers` can be taken: a path under base_url that reads back as
 * itself (no dot segment, query, fragment or backslash, which would make it match nothing), with
 * no empty segment, encoding or `;` parameters, naming at least one segment other than `*`, so it
 * selects some endpoints rather than all.
 */
export const isSecretEntry = (entry: string): boolean =>
  entry.length <= LONGEST_ENTRY &&
  entry.startsWith("/") &&
  new URL(entry, BASE).pathname === entry &&
  !entry.includes("//") &&
  !entry.includes("%") &&
  !entry.includes(";") &&
  wantedOf(entry).some((part) => part !== "*");

/** Whether a description's `api.secret_answers` can be taken: a few entries, each one that can. */
export const areSecretEntries = (entries: readonly string[]): boolean =>
  entries.length <= MOST_ENTRIES && entries.every(isSecretEntry);

/**
 * Whether a description's `api.secret_answers` drops or narrows one of the protected entries (the
 * stored description's, or the set connect kept after it was removed), which would let that
 * path's answers through the door observers see. An entry stays covered by one of the new entries
 * with no more segments, each `*` or the same; adding entries is fine.
 */
export const narrows = (
  protectedEntries: readonly string[],
  given: Service
): boolean => {
  const now = (given.api.secret_answers ?? []).map(wantedOf);
  return protectedEntries.some(
    (entry) => !now.some((wider) => covers(wider, wantedOf(entry)))
  );
};

/**
 * Why a registration that narrows the protected entries is refused while accounts use the
 * service. Said without the paths.
 */
export const narrowedSaid = (given: Service): Said =>
  say("secret-answers.narrowed", { service: nameOf(given) });

/**
 * Why a request goes through the wrong door, if it does, judged on the path it is sent to:
 * `connect::request` (`secret` false) refuses a path whose answer holds key material, and
 * `connect::request-secret` every other. A template that cannot be filled in is no such path; it
 * is refused before anything is sent as every request's is. Said without the path.
 */
export const wrongDoor = (
  service: Service,
  request: {
    readonly path: string;
    readonly params?: Readonly<Record<string, string>> | undefined;
  },
  secret: boolean
): Said | undefined => {
  // No entries: every path is an ordinary one, with nothing to fill in to tell.
  if ((service.api.secret_answers ?? []).length === 0) {
    return secret
      ? say("secret-answers.not-secret-path", { service: nameOf(service) })
      : undefined;
  }
  const filled =
    request.params === undefined
      ? { ok: true as const, path: request.path }
      : fillPath(request.path, request.params);
  const matched =
    filled.ok && isSecretPath(service.api.secret_answers, filled.path);
  if (matched === secret) {
    return undefined;
  }
  return say(
    secret ? "secret-answers.not-secret-path" : "secret-answers.secret-path",
    { service: nameOf(service) }
  );
};
