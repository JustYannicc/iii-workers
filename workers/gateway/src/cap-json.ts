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
// Track just the objects that affect charging, skipping arrays and user data.
const repeated = (json: string) => {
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
      } else if (ch === ":" && depth === scopes.length) {
        const current = scopes.at(-1);
        const key: unknown = JSON.parse(json.slice(start, index));
        if (
          current === undefined ||
          !Schema.is(Schema.String)(key) ||
          current.names.has(key)
        ) {
          return true;
        }
        current.names.add(key);
        nextScope = nested(current.scope, key);
      }
    }
  }
  return false;
};

export const requestFields = (bytes: Buffer) => {
  const json = bytes.toString("utf-8");
  const value = Option.getOrUndefined(decode(json));
  if (value === undefined) {
    return;
  }
  return repeated(json) ? "duplicate" : value;
};
