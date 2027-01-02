import { isUtf8 } from "node:buffer";

import { Option, Schema } from "effect";

const fields = Schema.Record(Schema.String, Schema.Unknown);
export type RequestFields = typeof fields.Type;
export const isObject = Schema.is(fields);
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(fields));

type Scope = "request" | "generation" | "fields";
const nested = (scope: Scope, key: string): Scope | undefined => {
  if (scope === "request") {
    if (key === "generationConfig" || key === "generation_config") {
      return "generation";
    }
    if (key === "thinking" || key === "reasoning" || key === "output_config") {
      return "fields";
    }
  }
  return scope === "generation" &&
    (key === "thinkingConfig" || key === "thinking_config")
    ? "fields"
    : undefined;
};

interface Members {
  readonly scope: Scope;
  readonly names: Set<string>;
}

const checkName = (raw: string, current: Members | undefined, all: boolean) => {
  const key: unknown = JSON.parse(raw);
  if (!all && key === "extra_body") {
    return "not_allowed";
  }
  if (current === undefined) {
    return;
  }
  if (!Schema.is(Schema.String)(key) || current.names.has(key)) {
    return "duplicate";
  }
  current.names.add(key);
  return nested(current.scope, key);
};

const scopeFor = (ch: string, all: boolean, next: Scope | undefined) => {
  if (all) {
    return "fields";
  }
  return ch === "{" ? next : undefined;
};

// A colon outside a string follows a member name. Model lists must have
// unique names throughout. A request needs this only in billing settings.
const scanMembers = (json: string, all = false) => {
  const scopes: Members[] = [];
  let nextScope: Scope | undefined = "request";
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let index = 0; index < json.length; index += 1) {
    const ch = json[index];
    if (quoted && ch === "\\") {
      index += 1;
    } else if (ch === '"') {
      if (!quoted) {
        start = index;
      }
      quoted = !quoted;
    } else if (!quoted) {
      if (ch === "{" || ch === "[") {
        if (all && depth >= 64) {
          return "not_allowed";
        }
        const scope = scopeFor(ch, all, nextScope);
        if (scope !== undefined) {
          scopes.push({ scope, names: new Set() });
        }
        nextScope = undefined;
        depth += 1;
      } else if (ch === "}" || ch === "]") {
        if (depth === scopes.length) {
          scopes.pop();
        }
        depth -= 1;
      } else if (ch === ":") {
        const current = depth === scopes.length ? scopes.at(-1) : undefined;
        const name = checkName(json.slice(start, index), current, all);
        if (name === "duplicate" || name === "not_allowed") {
          return name;
        }
        nextScope = name;
      }
    }
  }
  return "valid";
};

export const uniqueListFields = (json: string) =>
  scanMembers(json, true) === "valid";

export const requestFields = (bytes: Buffer) => {
  if (!isUtf8(bytes)) {
    return;
  }
  const json = bytes.toString("utf-8");
  const value = Option.getOrUndefined(decode(json));
  if (value === undefined) {
    return;
  }
  const invalid = scanMembers(json);
  if (invalid === "not_allowed") {
    return;
  }
  return invalid === "duplicate" ? invalid : value;
};
