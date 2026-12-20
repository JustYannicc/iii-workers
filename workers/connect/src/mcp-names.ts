// What an MCP server's accounts are called and how they read, with no engine in it: an account is
// the mcp-client entry <service id>-<label>, and mcp-client's states are said in a few plain ones.
// The guard's rule is mcp-guard.ts; mcp-accounts.ts does the calls.
import type { McpAccountState } from "./contracts.ts";

/** A label: lowercase letters, digits and dashes, a letter or digit first. */
const LABEL = /^[a-z0-9][a-z0-9-]*$/u;

/** mcp-client's own rule for an entry's name (valid_name in its config.rs). */
const ENTRY_NAME = /^[a-z0-9][a-z0-9-]{0,23}$/u;

/** The mcp-client entry an account of a service is: <service id>-<label>. */
export const serverName = (service: string, label: string) =>
  `${service}-${label}`;

/** Whether a label makes an entry name mcp-client takes, for this service. */
export const labelFits = (service: string, label: string) =>
  LABEL.test(label) && ENTRY_NAME.test(serverName(service, label));

/**
 * Whether an entry name would be taken by another service: it is another service's id, registered
 * or declared, or begins like another's entries
 * (`<other id>-`).
 */
export const nameCollides = (
  name: string,
  service: string,
  ids: readonly string[]
) =>
  ids.some(
    (other) =>
      other !== service && (name === other || name.startsWith(`${other}-`))
  );

/**
 * Whether an entry named in mcp-client is one of this service's accounts: it begins with the
 * service's id and a dash, and no other service whose id is longer and also begins it has a better
 * claim to it (an entry of `example-docs` is not one of `example`'s).
 */
export const ofService = (
  name: string,
  service: string,
  ids: readonly string[]
) =>
  name.startsWith(`${service}-`) &&
  !ids.some(
    (other) =>
      other !== service &&
      other.length > service.length &&
      (name === other || name.startsWith(`${other}-`))
  );

/** The label of one of this service's entries: its name after `<service id>-`. */
export const labelOf = (name: string, service: string) =>
  name.slice(service.length + 1);

const STATES = new Map<string, McpAccountState>([
  ["auth_failed", "sign_in_again"],
  ["config_error", "config_error"],
  ["connecting", "connecting"],
  ["disabled", "disabled"],
  ["needs_login", "sign_in_again"],
  ["ready", "connected"],
  ["unapproved", "unapproved"],
  ["unavailable", "unavailable"],
]);

/** mcp-client's state of an entry said plainly; one this connect does not know is unknown. */
export const stateOf = (state: string | undefined): McpAccountState =>
  state === undefined ? "not_listed" : (STATES.get(state) ?? "unknown");
