// What Atlassian's documents say a request may ask for: both stand-ins refuse any other value of a
// field that has a list of them, such as the status archived of a blog post, which only pages have.
import { Predicate } from "effect";
import type { JsonSchema } from "effect";

import { TABLES } from "../src/api.ts";

type Field = JsonSchema.JsonSchema;
const asField = (value: Field[string]): Field | undefined =>
  Predicate.isObject(value) ? value : undefined;

/** The values a field's schema lists, a list's through its items; none for a field that takes any. */
const listed = (
  schema: Field | undefined,
  defs: Readonly<Record<string, Field>>
): readonly string[] => {
  const { $ref: ref, enum: values, items } = schema ?? {};
  if (Predicate.isString(ref)) {
    return listed(defs[ref.replace("#/$defs/", "")], defs);
  }
  if (Array.isArray(values)) {
    return values.map(String);
  }
  return items === undefined ? [] : listed(asField(items), defs);
};

const operations = TABLES.flatMap((table) =>
  table.operations.map(({ input, method, path }) => ({
    defs: table.defs,
    fields: input.properties ?? {},
    isFixed: !path.includes("{"),
    method,
    path: new RegExp(
      `^${path.replace("/wiki", "").replaceAll(/\{[^}]+\}/gu, "[^/]+")}$`,
      "u"
    ),
  }))
).toSorted((one, other) => Number(other.isFixed) - Number(one.isFixed));

/** The field of a request whose value Atlassian does not list; `path` without the site's prefix. */
export const unlisted = ({
  method,
  path,
  query = {},
}: {
  readonly method: string;
  readonly path: string;
  readonly query?: Readonly<Record<string, string>> | undefined;
}): string | undefined => {
  const found = operations.find(
    (operation) => operation.method === method && operation.path.test(path)
  );
  return Object.entries(query).find(([name, value]) => {
    const values = listed(found?.fields[name], found?.defs ?? {});
    return (
      values.length > 0 && value.split(",").some((one) => !values.includes(one))
    );
  })?.[0];
};
