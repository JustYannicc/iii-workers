// Compose adds config_override to the active entry before the worker starts. The entry itself
// retains no source information. Only return paths from the worker's public schema, never values,
// arbitrary dictionary keys, other containers' declarations or parser diagnostics.
import { readFile } from "node:fs/promises";

import { Effect } from "effect";
import { parseDocument } from "yaml";

import { isRecord } from "./is-record.ts";
import type { jsonFormat } from "./json-format.ts";

type Fields = ReturnType<typeof jsonFormat>;

const paths = (
  fields: Fields,
  supplied: Fields,
  prefix: readonly string[]
): string[][] =>
  Object.entries(fields).flatMap(([name, field]) => {
    if (!Object.hasOwn(supplied, name)) {
      return [];
    }
    const path = [...prefix, name];
    const value = supplied[name];
    if (isRecord(field) && isRecord(field.properties) && isRecord(value)) {
      return paths(field.properties, value, path);
    }
    return [path];
  });

export const overridePaths = (text: string, worker: string, schema: Fields) => {
  const document = parseDocument(text, {
    logLevel: "silent",
    prettyErrors: false,
  });
  if (document.errors.length > 0 || document.warnings.length > 0) {
    return null;
  }
  const project: unknown = document.toJS({ maxAliasCount: 50 });
  if (
    !isRecord(project) ||
    !isRecord(project.containers) ||
    !Object.hasOwn(project.containers, worker)
  ) {
    return null;
  }
  const container = project.containers[worker];
  if (!isRecord(container) || !isRecord(schema.properties)) {
    return null;
  }
  const overrides = container.config_override;
  if (overrides === undefined || overrides === null) {
    return [];
  }
  return isRecord(overrides) ? paths(schema.properties, overrides, []) : null;
};

/** Read on demand. A missing or invalid definition never prevents a worker starting. */
export const settingsSources = (
  worker: string,
  schema: Fields,
  file = process.env.III_COMPOSE_FILE
) => {
  if (file === undefined || file === "") {
    return Effect.succeed([]);
  }
  return Effect.tryPromise({
    try: async () =>
      overridePaths(await readFile(file, "utf-8"), worker, schema),
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => null));
};
