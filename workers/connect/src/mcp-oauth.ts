// The declaration, the manager's template and the sign-in link must agree on OAuth.
import { isDeepStrictEqual } from "node:util";

import { publicAddress } from "./addresses.ts";
import type { McpEntry } from "./callees.ts";
import type { DeclaredReason } from "./contracts.ts";

type Entry = typeof McpEntry.Type;
type Settings = Pick<Entry["auth"], "client_metadata_url" | "scopes">;

// RFC 6749 section 3.3. Each element is one scope-token, never a space-separated list.
const TOKEN = /^[\u0021\u0023-\u005B\u005D-\u007E]+$/u;

const exactDocument = (address: string) => {
  if (
    !publicAddress(address, false) ||
    address.includes("?") ||
    address.includes("#")
  ) {
    return false;
  }
  const url = new URL(address);
  return url.href === address && url.pathname !== "/";
};

export const whyNotOAuth = ({
  client_metadata_url: document,
  scopes,
}: Settings): DeclaredReason | undefined => {
  if (document !== undefined && !exactDocument(document)) {
    return "client_metadata_url_invalid";
  }
  if (scopes === undefined) {
    return document === undefined ? undefined : "mcp_scopes_invalid";
  }
  if (
    scopes.length === 0 ||
    new Set(scopes).size !== scopes.length ||
    !scopes.every((scope) => TOKEN.test(scope))
  ) {
    return "mcp_scopes_invalid";
  }
  return undefined;
};

/** Only bare OAuth works with a manager from before templates. */
export const templateProblem = (
  service: string,
  entry: Entry,
  templates:
    | readonly { readonly prefix: string; readonly entry: unknown }[]
    | undefined
) => {
  if (templates === undefined) {
    return entry.auth.scopes === undefined &&
      entry.auth.client_metadata_url === undefined
      ? undefined
      : "unsupported";
  }
  const matches = templates.filter(({ prefix }) => prefix === `${service}-`);
  return matches.length === 1 && isDeepStrictEqual(matches[0]?.entry, entry)
    ? undefined
    : "changed";
};

/** The URL is never rewritten. A missing or repeated pinned value is a refusal too. */
export const matchesSignIn = (address: string, auth: Settings) => {
  const params = new URL(address).searchParams;
  const matches = (key: string, value: string | undefined) =>
    value === undefined || isDeepStrictEqual(params.getAll(key), [value]);
  return (
    matches("scope", auth.scopes?.join(" ")) &&
    matches("client_id", auth.client_metadata_url)
  );
};
