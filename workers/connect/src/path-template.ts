// A request path given as a template and its params, as `connect::request` takes it: the worker
// writes `/gmail/v1/users/me/settings/sendAs/{email}` with `{ email }`, and connect fills it in
// here. What connect records about the request (its span, its failures) names the template, so a
// person's words in a path (an address, a calendar id, a sheet's tab, a file in a repository) stay
// off traces in a process with payloads off, as their words in a query already do.
//
// Three forms: `{name}` is the value encoded with encodeURIComponent, one segment, a `/` in it sent
// as `%2F` (as GitLab wants a project's full path); `{name*}` is several segments, the value split
// on `/` and each part encoded, joined with real slashes (an artifact's path in a repository);
// `{+name}` is a path a caller gave whole and already encoded, put in as it is, for an API's raw
// passthrough. encodeURIComponent leaves `.` and `..` as they are, and a URL resolves them, so a
// value or a segment that is empty, `.` or `..`, or decodes to one, is refused. `{+name}` holds only
// the characters of a path (RFC 3986's unreserved, sub-delims, `:`, `@`, `/` and well-formed `%XX`),
// none of its segments empty or a dot segment once or twice decoded, and comes after a fixed
// prefix that ends in `/` (`/api/v4/{+raw}`), never as the whole path. What connect records
// shows it as `<raw path>`. The filled-in path then goes through every check a plain path does, on
// the URL it makes. Why a template is refused is said in connect's own words: the template and its
// param names are a caller's, so they are not repeated.
import { say } from "./said.ts";
import type { Said } from "./said.ts";

/** `{name}`, `{name*}` or `{+name}`; the name is letters, digits and `_`, not starting with a digit. */
const PLACEHOLDER = /\{(?<raw>\+?)(?<name>[A-Za-z_]\w*)(?<many>\*?)\}/gu;

/**
 * Two placeholders side by side, `{a}{b}` (`{a}{b*}` and `{a}{+b}` alike). Connect fills them in,
 * but the second can only be a literal part handed over as a param, which goes out encoded as part
 * of one segment (`/close` as `%2Fclose`) and is refused when empty: the literal belongs in the
 * template. The stand-in in testing.ts refuses such a template, and `pnpm check:worker` finds it in
 * a worker's source.
 */
const SIDE_BY_SIDE = /\{\+?[A-Za-z_]\w*\*?\}\{\+?[A-Za-z_]\w*\*?\}/u;
export const hasSideBySide = (template: string): boolean =>
  SIDE_BY_SIDE.test(template);

/** `{+name}`, as it is shown wherever connect records the template. */
const RAW = /\{\+[A-Za-z_]\w*\}/gu;
const RAW_SHOWN = "<raw path>";

/** A path's characters (RFC 3986 `pchar` and `/`), each `%` starting a well-formed triplet. */
const PATH_CHARACTERS =
  /^(?:[A-Za-z0-9\-._~!$&'()*+,;=:@/]|%[0-9A-Fa-f]{2})+$/u;

/** What names no segment of a path, or a dot segment the URL resolves. */
const NOT_A_SEGMENT = new Set(["", ".", ".."]);

export const decoded = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const namesNoSegment = (value: string) =>
  NOT_A_SEGMENT.has(value) || NOT_A_SEGMENT.has(decoded(value));

/** A segment of a raw path that names nothing: empty, or a dot segment decoded once or twice. */
const rawNamesNoSegment = (segment: string) =>
  namesNoSegment(segment) || NOT_A_SEGMENT.has(decoded(decoded(segment)));

/** Whether a raw path holds only a path's characters and segments that each name something. */
const isRawPath = (value: string) =>
  PATH_CHARACTERS.test(value) && !value.split("/").some(rawNamesNoSegment);

/** The template as connect records it: a raw path shown as `<raw path>`, never its value. */
export const shownTemplate = (template: string): string =>
  template.replaceAll(RAW, RAW_SHOWN);

/**
 * Why a template's `{+name}` is out of place, if it is: one at most, and only after a fixed
 * prefix that starts and ends with `/` and is more than `/`, so it cannot take the path's root.
 */
const misplacedRaw = (template: string): Said | undefined => {
  const raws = [...template.matchAll(PLACEHOLDER)].filter(
    (match) => match.groups?.raw === "+"
  );
  const [first] = raws;
  if (first === undefined) {
    return undefined;
  }
  if (raws.length > 1) {
    return say("path-template.raw-twice");
  }
  const prefix = template.slice(0, first.index);
  // A prefix the URL would read as it is: no query, fragment or dot segment it would resolve away.
  const fixed =
    prefix.length > 1 &&
    prefix.startsWith("/") &&
    prefix.endsWith("/") &&
    !/[{}?#\\]/u.test(prefix) &&
    // check-public: allow-next-line a placeholder base, never fetched
    new URL(prefix, "http://path.invalid").pathname === prefix;
  return fixed ? undefined : say("path-template.raw-misplaced");
};

export type Filled =
  | { readonly ok: true; readonly path: string }
  | {
      readonly ok: false;
      // Connect's words, rendered, for a worker that passes them on as text (web-sessions).
      readonly reason: string;
      // The phrase they were rendered from, for a failure connect raises.
      readonly said: Said;
    };

const refused = (said: Said): Filled => ({
  ok: false,
  reason: said.text,
  said,
});

/**
 * The path with every placeholder filled from `params`, or why it cannot be: a placeholder with
 * no param, a param with no placeholder, a brace that is not a placeholder, or a value or segment
 * that would name nothing (empty, `.` or `..`, or one of them encoded).
 */
export const fillPath = (
  template: string,
  params: Readonly<Record<string, string>>
): Filled => {
  const named = new Set<string>();
  for (const match of template.matchAll(PLACEHOLDER)) {
    named.add(match.groups?.name ?? "");
  }
  const both = [...template.matchAll(PLACEHOLDER)].some(
    (match) => match.groups?.raw === "+" && match.groups.many === "*"
  );
  if (both || /[{}]/u.test(template.replaceAll(PLACEHOLDER, ""))) {
    return refused(say("path-template.stray-brace"));
  }
  const misplaced = misplacedRaw(template);
  if (misplaced !== undefined) {
    return refused(misplaced);
  }
  const missing = [...named].filter((name) => !Object.hasOwn(params, name));
  if (missing.length > 0) {
    return refused(say("path-template.missing", { count: missing.length }));
  }
  const unused = Object.keys(params).filter((name) => !named.has(name));
  if (unused.length > 0) {
    return refused(say("path-template.unused", { count: unused.length }));
  }
  const empty = [...template.matchAll(PLACEHOLDER)].find((match) => {
    const value = params[match.groups?.name ?? ""] ?? "";
    if (match.groups?.raw === "+") {
      return !isRawPath(value);
    }
    return match.groups?.many === "*"
      ? value.split("/").some(namesNoSegment)
      : namesNoSegment(value);
  });
  if (empty !== undefined) {
    const { many = "", raw = "" } = empty.groups ?? {};
    if (raw === "+") {
      return refused(say("path-template.raw-bad"));
    }
    return refused(
      many === "*"
        ? say("path-template.segment-empty")
        : say("path-template.value-empty")
    );
  }
  return {
    ok: true,
    path: template.replaceAll(
      PLACEHOLDER,
      (_match, raw: string, name: string, many: string) => {
        const value = params[name] ?? "";
        if (raw === "+") {
          return value;
        }
        return many === "*"
          ? value.split("/").map(encodeURIComponent).join("/")
          : encodeURIComponent(value);
      }
    ),
  };
};
