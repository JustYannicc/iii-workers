// What a service's connect `withhold` means for its generated functions: which fields connect
// replaces in an answer to a request for a path (read as connect reads it), an answer's schema
// loosened where a field is withheld, and the credentials a request body would send.
import type { Withheld } from "connect/contracts";
import type { JsonSchema } from "effect";

import type { OperationTable, Refusal } from "./api.ts";

/**
 * A path's segments as connect reads them: dot segments resolved as the request URL resolves
 * them, no query, and each segment decoded.
 */
const segmentsOf = (path: string): string[] =>
  // check-public: allow-next-line a placeholder base, never fetched
  new URL(path, "http://path.invalid").pathname
    .split("/")
    .filter((part) => part !== "")
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });

/**
 * The fields connect withholds from the answer to a request for `path`, as it reads a service's
 * `withhold`: a name everywhere, a `{ path, fields }` entry where the request's path starts with
 * the entry's segments (`*` matching any one).
 */
export const withheldAt = (
  entries: readonly Withheld[] | undefined,
  path: string
): string[] =>
  (entries ?? []).flatMap((entry) => {
    if (typeof entry === "string") {
      return [entry];
    }
    const wanted = segmentsOf(entry.path);
    const asked = segmentsOf(path);
    return asked.length >= wanted.length &&
      wanted.every((part, at) => part === "*" || part === asked[at])
      ? [...entry.fields]
      : [];
  });

/** Every field name a service's `withhold` names, wherever it names it. */
export const withheldNames = (
  withhold: readonly Withheld[]
): ReadonlySet<string> =>
  new Set(
    withhold.flatMap((entry) =>
      typeof entry === "string" ? [entry] : entry.fields
    )
  );

/**
 * An answer's schema with every withheld field taking any JSON: connect answers `[withheld]` in
 * its place, a string where Atlassian documents an object or a list.
 */
export const loosenWithheld = (
  schema: unknown,
  names: ReadonlySet<string>
): unknown => {
  if (Array.isArray(schema)) {
    return schema.map((each: unknown) => loosenWithheld(each, names));
  }
  if (typeof schema !== "object" || schema === null) {
    return schema;
  }
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]: [string, unknown]) => [
      key,
      key === "properties" &&
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).map(([name, property]: [string, unknown]) => [
              name,
              names.has(name) ? {} : loosenWithheld(property, names),
            ])
          )
        : loosenWithheld(value, names),
    ])
  );
};

/** The answers' definitions and schemas of a table, with the withheld fields loosened. */
export const answersOf = (
  table: OperationTable,
  withhold: readonly Withheld[]
) => {
  const names = withheldNames(withhold);
  if (names.size === 0) {
    return {
      defs: table.defs,
      outputs: table.operations.map((operation) => operation.output),
    };
  }
  // Only the answers' definitions (`Answer.*`, which scripts/openapi.ts relaxes): an input keeps
  // its documented field.
  const defs: JsonSchema.Definitions = Object.fromEntries(
    Object.entries(table.defs).map(([name, schema]) => [
      name,
      name.startsWith("Answer.")
        ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the same schema, a property replaced by {}
          (loosenWithheld(schema, names) as JsonSchema.JsonSchema)
        : schema,
    ])
  );
  const outputs = table.operations.map(
    (operation) =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the same schema, a property replaced by {}
      loosenWithheld(operation.output, names) as JsonSchema.JsonSchema
  );
  return { defs, outputs };
};

/**
 * The withheld names a request body carries, at any depth: a credential a caller would send in
 * clear. A credential comes in as a reference or not at all.
 */
export const credentialsIn = (
  body: unknown,
  fields: readonly string[]
): string[] => {
  if (fields.length === 0 || typeof body !== "object" || body === null) {
    return [];
  }
  const found = Array.isArray(body)
    ? body.flatMap((item: unknown) => credentialsIn(item, fields))
    : Object.entries(body).flatMap(([key, value]: [string, unknown]) => [
        ...(fields.includes(key) ? [key] : []),
        ...credentialsIn(value, fields),
      ]);
  return [...new Set(found)];
};

/**
 * Why a request is refused before it is sent, when its body carries a credential the service
 * withholds on the request's path; undefined when it carries none.
 */
export const bodyRefusal = (
  request: { readonly path: string; readonly body?: unknown },
  withhold: readonly Withheld[] | undefined
): Refusal | undefined => {
  const credentials = credentialsIn(
    request.body,
    withheldAt(withhold, request.path)
  );
  return credentials.length === 0
    ? undefined
    : {
        reason: `Its body carries ${credentials.join(" and ")}, a credential this service withholds; a credential is not taken in clear.`,
        route:
          "connect putting a secret the caller names by secret:// reference into the request body.",
      };
};
