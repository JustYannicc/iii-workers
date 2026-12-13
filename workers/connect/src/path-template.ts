// A request path given as a template and its params, as `connect::request` takes it: the worker
// writes `/gmail/v1/users/me/settings/sendAs/{email}` with `{ email }`, and connect fills it in
// here. What connect records about the request (its span, its failures) names the template, so a
// person's words in a path (an address, a calendar id, a sheet's tab, a file in a repository) stay
// off traces in a process with payloads off, as their words in a query already do.
//
// Two forms: `{name}` is the value encoded with encodeURIComponent, one segment, a `/` in it sent
// as `%2F` (as GitLab wants a project's full path); `{name*}` is several segments, the value split
// on `/` and each part encoded, joined with real slashes (an artifact's path in a repository).
// encodeURIComponent leaves `.` and `..` as they are, and a URL resolves them, so a value or a
// segment that is empty, `.` or `..`, or decodes to one, is refused. The filled-in path then goes
// through every check a plain path does, on the URL it makes.

/** `{name}` or `{name*}`; the name is letters, digits and `_`, not starting with a digit. */
const PLACEHOLDER = /\{(?<name>[A-Za-z_]\w*)(?<many>\*?)\}/gu;

/** What names no segment of a path, or a dot segment the URL resolves. */
const NOT_A_SEGMENT = new Set(["", ".", ".."]);

const decoded = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const namesNoSegment = (value: string) =>
  NOT_A_SEGMENT.has(value) || NOT_A_SEGMENT.has(decoded(value));

export type Filled =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly reason: string };

const refused = (reason: string): Filled => ({ ok: false, reason });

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
  if (/[{}]/u.test(template.replaceAll(PLACEHOLDER, ""))) {
    return refused(
      `${template} holds a { or } that is not a placeholder: write {name} or {name*}, the name letters, digits and _`
    );
  }
  const missing = [...named].filter((name) => !Object.hasOwn(params, name));
  if (missing.length > 0) {
    return refused(
      `${template} names ${missing.map((name) => `{${name}}`).join(", ")} without a param of that name`
    );
  }
  const unused = Object.keys(params).filter((name) => !named.has(name));
  if (unused.length > 0) {
    return refused(
      `params ${unused.join(", ")} have no placeholder in ${template}: put {${unused[0] ?? ""}} where each goes, or leave it out`
    );
  }
  const empty = [...template.matchAll(PLACEHOLDER)].find((match) => {
    const value = params[match.groups?.name ?? ""] ?? "";
    return match.groups?.many === "*"
      ? value.split("/").some(namesNoSegment)
      : namesNoSegment(value);
  });
  if (empty !== undefined) {
    const { many = "", name = "" } = empty.groups ?? {};
    return refused(
      many === "*"
        ? `{${name}*} in ${template} has a segment that is empty, . or .., which names nothing`
        : `{${name}} in ${template} is empty, . or .., which names no segment`
    );
  }
  return {
    ok: true,
    path: template.replaceAll(
      PLACEHOLDER,
      (_match, name: string, many: string) => {
        const value = params[name] ?? "";
        return many === "*"
          ? value.split("/").map(encodeURIComponent).join("/")
          : encodeURIComponent(value);
      }
    ),
  };
};

/** What stands in for a param's value where the template cannot: in an error a service echoed. */
export const REDACTED = "REDACTED";

// A value this short is hardly anything of a person's, and blanking it would mangle the message.
const SHORTEST_BLANKED = 3;

/**
 * A message that may hold the filled-in path, with the template in its place and any param's value
 * that is left, as it is or encoded, blanked: a transport error names the URL it was sent to.
 */
export const withTemplate = (
  message: string,
  filled: string,
  template: string,
  params: Readonly<Record<string, string>>
): string => {
  // The filled-in path goes out first, then what is left of any value; the template goes in last,
  // so a value that happens to spell part of it does not blank the template.
  const parts = filled === "" ? [message] : message.split(filled);
  const values = Object.values(params)
    .flatMap((value) => [value, encodeURIComponent(value)])
    .filter((value) => value.length >= SHORTEST_BLANKED)
    // The longest first, so a value inside another is not blanked out of it first.
    .toSorted((a, b) => b.length - a.length);
  const blank = (part: string) => {
    let text = part;
    for (const value of values) {
      text = text.replaceAll(value, REDACTED);
    }
    return text;
  };
  return parts.map(blank).join(template);
};
