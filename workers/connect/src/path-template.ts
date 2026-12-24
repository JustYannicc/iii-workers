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
// prefix that ends in `/` (`/api/v4/{+raw}`), never as the whole path. No form takes a value with a
// control character or a line separator in it, plain or percent-encoded, once or twice: some
// services read an id line by line, and would take a part of it for the whole. What connect records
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

/**
 * A control character (C0, DEL or C1) or one of Unicode's own line and paragraph separators, as it
 * is or percent-encoded, in the overlong forms a careless decoder takes too. A `%` before 80 to 9F
 * alone is no character of UTF-8, so a name such as `90%80` holds none; `90%10` does.
 */
const CONTROL =
  /[\p{Cc}\u2028\u2029]|%(?:[01][0-9a-f]|7f|c2%[89][0-9a-f]|e2%80%a[89]|(?:c0|e0%80|f0%80%80)%[89][0-9a-f]|c1%bf)/iu;

/** A character of UTF-8 of more than one byte, percent-encoded. */
const WIDE =
  /%(?:[cd][0-9a-f]|e[0-9a-f]%[89ab][0-9a-f]|f[0-7](?:%[89ab][0-9a-f]){2})%[89ab][0-9a-f]/giu;
/** A C1 control as Latin-1 has it: one byte. */
const NARROW = /%[89][0-9a-f]/iu;
/** A printable ASCII character, percent-encoded: all that a second encoding is made of. */
const ASCII = /%(?:[2-6][0-9a-f]|7[0-9a-e])/giu;

/**
 * Whether a service would find a control character in a value, decoding the path once or twice. The
 * encoded forms go out with their own `%` encoded, so what they hold shows at the second decoding.
 * A raw path goes out as it is: it is also read as Latin-1, and once more without its first layer.
 * By patterns alone, so a long value of bytes that decode to nothing costs no more than another.
 */
const holdsControl = (value: string, raw: boolean): boolean =>
  CONTROL.test(value) ||
  (raw &&
    (NARROW.test(value.replaceAll(WIDE, "-")) ||
      CONTROL.test(
        value.replaceAll(ASCII, (encoded) =>
          String.fromCodePoint(Number.parseInt(encoded.slice(1), 16))
        )
      )));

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
 * no param, a param with no placeholder, a brace that is not a placeholder, a value that holds a
 * control character, or a value or segment that would name nothing (empty, `.` or `..`, or one of
 * them encoded).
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
  const controlled = [...template.matchAll(PLACEHOLDER)].some((match) =>
    holdsControl(
      params[match.groups?.name ?? ""] ?? "",
      match.groups?.raw === "+"
    )
  );
  if (controlled) {
    return refused(say("path-template.control-character"));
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
