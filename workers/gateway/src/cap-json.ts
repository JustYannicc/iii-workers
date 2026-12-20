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

// Run only on validated JSON. A colon outside a string follows a member name.
// Reject extra_body anywhere, and check duplicate names in billing settings.
const scanMembers = (json: string) => {
  const scopes: { scope: Scope; names: Set<string> }[] = [];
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
        if (ch === "{" && nextScope !== undefined) {
          scopes.push({ scope: nextScope, names: new Set() });
        }
        nextScope = undefined;
        depth += 1;
      } else if (ch === "}" || ch === "]") {
        if (depth === scopes.length) {
          scopes.pop();
        }
        depth -= 1;
      } else if (ch === ":") {
        const key: unknown = JSON.parse(json.slice(start, index));
        if (key === "extra_body") {
          return "not_allowed";
        }
        if (depth !== scopes.length) {
          continue;
        }
        const current = scopes.at(-1);
        if (
          current === undefined ||
          !Schema.is(Schema.String)(key) ||
          current.names.has(key)
        ) {
          return "duplicate";
        }
        current.names.add(key);
        nextScope = nested(current.scope, key);
      }
    }
  }
  return "valid";
};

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
