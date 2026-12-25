// Which requests' answers are files, by the path templates a description names in `api.files`: a
// download of one is handed on as it came. A request asks for one by the template itself, as an input
// or a capture is found (inputs.ts), so nothing a caller gives makes another path one: not a path
// written out, not another method, not a header. Its values are looked at too, decoded as often as
// anything on the way may: one that leads out of its place (`x/../y`) asks for no file, and neither
// does a `{name}` with a slash in it, unless the entry says in `slashes` that the service takes one
// there for a part of the name. Where a redirect within the service ends at another path, that path
// has to be one the description names as well.
//
// `whyNotFiles` refuses a description whose files can be where connect keeps something back. A name in
// `slashes` is taken at the description's word there: it is one name, whatever it holds.
import { isString } from "effect/Predicate";

import type { ApiRequest, ApiResponse } from "./api.ts";
import type { Service } from "./contracts.ts";
import { decoded, hasSideBySide } from "./path-template.ts";
import { say } from "./said.ts";
import type { Said } from "./said.ts";

const MOST_FILES = 64;
const LONGEST_PATH = 256;

/** `{name}` or `{name*}`: never `{+name}`, a path that a caller gives whole. */
const PLACEHOLDER = /\{(?<name>[A-Za-z_]\w*)(?<many>\*?)\}/gu;
const NOT_A_SEGMENT = new Set(["", ".", ".."]);
const SEPARATOR = /[/\\]/u;
/** A segment's parameters, which a service may leave out: `..;x`. */
const PARAMETERS = /;.*$/su;
const EXTENSION = /\.[a-z0-9]+$/iu;
/** How often a value is decoded: by the service, by a proxy before it, and by one that does so twice. */
const DECODES = 3;

type File = NonNullable<Service["api"]["files"]>[number];

const isFilled = (path: string) => path.includes("{");

const escaped = (text: string) =>
  text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

/** A template as a pattern of the paths it makes, each value a group of its own. */
const patternOf = (template: string) => {
  const literals = template.split(/\{\w+\*?\}/u).map(escaped);
  const values = Array.from(template.matchAll(PLACEHOLDER), ({ groups }) =>
    groups?.many === "*" ? "(.+)" : "([^/]+)"
  );
  return new RegExp(
    `^${literals.map((text, at) => `${text}${values[at] ?? ""}`).join("")}$`,
    "u"
  );
};

/** Every `%XX` as its byte, also beside a `%` that begins none, which a decoder may pass over. */
const unescaped = (text: string) =>
  text.replaceAll(/%[0-9a-f]{2}/giu, (byte) =>
    String.fromCodePoint(Number.parseInt(byte.slice(1), 16))
  );

/** A value as it was sent, and as each decoding of it reads. */
const everyReading = (value: string) => {
  const read = [value];
  for (let times = 0; times < DECODES; times += 1) {
    read.push(unescaped(read.at(-1) ?? ""));
  }
  return read;
};

/** Whether a value stays in its place: one name, or, where it may be several, each below the last. */
const staysInPlace = (value: string, isSeveral: boolean) =>
  everyReading(value).every((read) => {
    const parts = read.split(SEPARATOR);
    return (
      (isSeveral || parts.length === 1) &&
      !parts.some((part) => NOT_A_SEGMENT.has(part.replace(PARAMETERS, "")))
    );
  });

/** A template's placeholders, in order, and whether each may hold a slash. */
const placeholdersOf = ({ path, slashes = [] }: File) =>
  Array.from(path.matchAll(PLACEHOLDER), ({ groups }) => {
    const { many = "", name = "" } = groups ?? {};
    return { isMany: many === "*", isSlashed: slashes.includes(name), name };
  });

/** Whether a path, as it is sent, is one this entry makes. */
const makes = (file: File, pathname: string) => {
  const values = patternOf(file.path).exec(pathname)?.slice(1);
  return (
    values !== undefined &&
    placeholdersOf(file).every(({ isMany, isSlashed }, at) =>
      staysInPlace(values[at] ?? "", isMany || isSlashed)
    )
  );
};

export const isSuccess = (status: number) => status >= 200 && status < 300;

/** How a request went out, and what came back. */
interface Exchanged {
  /** The address that answered: another host's, such as a store's, is wherever the service sent it. */
  readonly ended: URL;
  /** A caller's own request, with no secret filled in that an answer could repeat. */
  readonly isPlain: boolean;
  /** The address the request's path was filled in to. */
  readonly sent: URL;
  readonly status: number;
  /** It was JSON that connect does not read, so it may be a failure nobody was told of. */
  readonly untrusted: boolean;
}

/** Whether what came back is a file the description names. */
export const answersFile = (
  { api }: Service,
  request: ApiRequest & { readonly sign?: unknown },
  { ended, isPlain, sent, status, untrusted }: Exchanged
): boolean => {
  const files = api.files ?? [];
  return (
    isPlain &&
    isSuccess(status) &&
    !(untrusted && api.failed !== undefined) &&
    request.method === "GET" &&
    request.answer === "base64" &&
    request.media === undefined &&
    request.url === undefined &&
    request.sign === undefined &&
    isFilled(request.path) === (request.params !== undefined) &&
    files.some(
      (file) => file.path === request.path && makes(file, sent.pathname)
    ) &&
    (ended.origin !== sent.origin ||
      files.some((file) => makes(file, ended.pathname)))
  );
};

/** That something in the bytes was changed, for their caller to say. */
export const saidBlanked = (
  answer: Pick<ApiResponse, "blanked" | "status">
): Pick<ApiResponse, "blanked"> =>
  answer.blanked === true ? { blanked: true } : {};

/** Whether a path can be taken: a template below a fixed first part, which reads back as itself. */
const isTemplate = (path: string) => {
  const literal = path.replaceAll(PLACEHOLDER, "x");
  const many = path.match(/\*\}/gu)?.length ?? 0;
  return (
    path.length <= LONGEST_PATH &&
    /^\/[\w.~-]+(?:\/|$)/u.test(path) &&
    !/[{}%;?#\\]/u.test(literal) &&
    !literal.includes("//") &&
    // check-public: allow-next-line a placeholder base, never fetched
    new URL(literal, "http://path.invalid").pathname === literal &&
    many <= 1 &&
    !hasSideBySide(path)
  );
};

/** Whether `slashes` names placeholders of the path, each `{name}`: `{name*}` takes slashes anyway. */
const marksItsOwn = (file: File) => {
  const names = new Set(
    placeholdersOf(file).flatMap(({ isMany, name }) => (isMany ? [] : [name]))
  );
  return (file.slashes ?? []).every((name) => names.has(name));
};

/** A path's segments as a service reads them: dot segments resolved, each decoded. */
const segmentsOf = (path: string) =>
  // check-public: allow-next-line a placeholder base, never fetched
  new URL(path, "http://path.invalid").pathname
    .split("/")
    .filter((part) => part !== "")
    .map(decoded);
/** A segment as a service may read it: in any case, and with or without an ending. */
const readings = (segment: string) => {
  const lower = segment.toLowerCase();
  return [lower, lower.replace(EXTENSION, "")];
};

/** Whether a template's segment can be the one `wanted` names, or that one with an ending. */
const canBe = (part: string, wanted: string) =>
  wanted === "*" ||
  isFilled(wanted) ||
  readings(part).some((read) =>
    readings(wanted)
      .map((word) => word.replaceAll("/", "-"))
      .some(
        (word) =>
          patternOf(read).test(word) ||
          (isFilled(read) && patternOf(read).test(`${word}.x`))
      )
  );

/**
 * Whether a file can be where `kept` names: at any path that starts with its segments, `*` or a
 * placeholder standing for any one of them. `{name*}` can be anywhere below its place; so can a name in
 * `slashes`, unless it is taken at its word.
 */
const reaches = (file: File, kept: string, atItsWord: boolean) => {
  const parts = segmentsOf(file.path);
  const goesOn = placeholdersOf(file)
    .filter(({ isMany, isSlashed }) => isMany || (isSlashed && !atItsWord))
    .map(({ isMany, name }) => `{${name}${isMany ? "*" : ""}}`);
  for (const [at, wanted] of segmentsOf(kept).entries()) {
    const part = parts[at];
    if (part === undefined) {
      return false;
    }
    if (goesOn.some((name) => part.includes(name))) {
      return true;
    }
    if (!canBe(part, wanted)) {
      return false;
    }
  }
  return true;
};

/**
 * Why `api.files` cannot be taken, if it cannot: a path that is no such template, or one whose answers
 * connect has to read: where a field is withheld, key material comes, a value is captured, or the
 * service lists its own addresses with their tokens.
 */
export const whyNotFiles = ({ api }: Service): Said | undefined => {
  const files = api.files ?? [];
  if (files.length === 0) {
    return undefined;
  }
  if (
    files.length > MOST_FILES ||
    !files.every((file) => isTemplate(file.path) && marksItsOwn(file))
  ) {
    return say("file-answers.paths");
  }
  const withheld = (api.withhold ?? []).flatMap((entry) =>
    isString(entry) ? [] : [entry.path]
  );
  // What nobody may be handed at all is held to more than the description's word.
  const secret = [
    ...(api.secret_answers ?? []),
    ...(api.captures ?? []).map(({ path }) => path),
  ];
  const isKeptBack = (file: File) =>
    withheld.some((kept) => reaches(file, kept, true)) ||
    secret.some((kept) => reaches(file, kept, false));
  return api.discovered !== undefined || files.some(isKeptBack)
    ? say("file-answers.kept-back")
    : undefined;
};
