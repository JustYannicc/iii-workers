// The caller's half of the `secrets` worker's manager token, by the rules of iii's own crate for it
// (`crates/secrets-manager` in iii-hq/workers). No Effect here, so a plain script can use it too.
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const STATUS_FUNCTION = "secrets::status";
export const TOKEN_VARIABLE = "III_SECRETS_MANAGER_TOKEN";
const TOKEN_FILE = "manager.token";
const MIN_LENGTH = 32;
/** A token is under 100 bytes; anything longer is some other file. */
const MAX_BYTES = 4096;

const TAKES_TOKEN = new Set([
  "secrets::access",
  "secrets::delete",
  "secrets::import",
  "secrets::set",
]);

/** Whether a function changes any secret for a call that carries the token. */
export const takesManagerToken = (functionId: string): boolean =>
  TAKES_TOKEN.has(functionId);

const announced = Schema.decodeUnknownOption(
  Schema.Struct({
    manager: Schema.Struct({
      token_file: Schema.optionalKey(Schema.String),
      token_source: Schema.Literals(["env", "file"]),
    }),
  })
);

// The path comes from another worker: read nothing but a small regular file of that one name.
const fileText = (file: string | undefined): string | undefined => {
  if (
    file === undefined ||
    !path.isAbsolute(file) ||
    path.basename(file) !== TOKEN_FILE
  ) {
    return undefined;
  }
  try {
    const found = statSync(file);
    return found.isFile() && found.size <= MAX_BYTES
      ? readFileSync(file, "utf-8")
      : undefined;
  } catch {
    return undefined;
  }
};

/** Whether the `secrets` worker that gave this `secrets::status` takes a manager token at all. */
export const announcesManagerToken = (status: Schema.Json): boolean =>
  Option.isSome(announced(status));

/**
 * The token that `status`, the answer of `secrets::status`, points to. None for a `secrets` worker
 * from before the token, which says nothing about it, and for a file this process cannot read (the
 * call is then refused, with a message that says what to do).
 */
export const managerToken = (
  status: Schema.Json,
  variable: string | undefined = process.env[TOKEN_VARIABLE]
): string | undefined => {
  const said = Option.getOrUndefined(announced(status));
  if (said === undefined) {
    return undefined;
  }
  const { token_file: file, token_source: source } = said.manager;
  const token = (source === "env" ? variable : fileText(file))?.trim() ?? "";
  return token.length >= MIN_LENGTH && !/\s/u.test(token) ? token : undefined;
};
