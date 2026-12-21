// The account and its grant share a state record. A page can grant only the sign-in
// it displayed, and only if nobody changed the decision while the dialog was open.
import { isDeepStrictEqual } from "node:util";

import { Effect, Option, Struct } from "effect";

import type { McpAccess } from "./contracts.ts";
import { entryOf, findManaged, mcpAccounts } from "./mcp-account-records.ts";
import type {
  KeptMcpAccountRecord,
  McpService,
} from "./mcp-account-records.ts";
import type { managedSnapshot } from "./mcp-client-calls.ts";
import { refused, signedBinding } from "./mcp-client-calls.ts";
import { labelFits, serverName } from "./mcp-names.ts";
import { templateProblem } from "./mcp-oauth.ts";

export const supportsGrants = (service: McpService) =>
  service.id === "cloudflare" &&
  service.auth.url === "https://mcp.cloudflare.com/mcp";

export const matchesAccount = (
  record: KeptMcpAccountRecord,
  service: McpService
) =>
  supportsGrants(service) &&
  record.service === service.id &&
  record.url === service.auth.url &&
  isDeepStrictEqual(record.auth ?? { type: "oauth" }, entryOf(service).auth) &&
  labelFits(service.id, record.label) &&
  record.server === serverName(service.id, record.label) &&
  record.removing === undefined;

/** Recheck the operator template even when a page already showed a signed-in account. */
export const currentForGrant = (
  service: McpService,
  record: KeptMcpAccountRecord,
  snapshot: Effect.Success<typeof managedSnapshot>
) => {
  const mine = findManaged(snapshot.servers, record.server);
  return (
    matchesAccount(record, service) &&
    mine?.conflict === false &&
    mine.fingerprint === record.fingerprint &&
    (snapshot.templates === undefined
      ? mine.stale === undefined
      : mine.stale === false) &&
    templateProblem(service.id, entryOf(service), snapshot.templates) ===
      undefined
  );
};

export const revisionOf = (record: KeptMcpAccountRecord) =>
  record.revision ?? record.written_at;

type Access = typeof McpAccess.Type;

export const accessForPage = Effect.fn("connect.accessForPage")(
  function* accessForPage(
    service: McpService,
    record: KeptMcpAccountRecord,
    snapshot: Effect.Success<typeof managedSnapshot>
  ) {
    const revision = revisionOf(record);
    const saved = record.grant?.binding;
    if (!currentForGrant(service, record, snapshot)) {
      return;
    }
    const current = yield* signedBinding(
      record.server,
      record.fingerprint
    ).pipe(Effect.option);
    if (Option.isNone(current)) {
      return;
    }
    const { generation, fingerprint } = current.value;
    const same =
      saved?.generation === generation && saved.fingerprint === fingerprint;
    const savedState = same ? "granted" : "previous";
    const access: Access = {
      generation,
      revision,
      state: saved === undefined ? "off" : savedState,
    };
    return access;
  }
);

export const withoutGrant = (record: KeptMcpAccountRecord) =>
  record.service === "cloudflare"
    ? { ...Struct.omit(record, ["grant"]), revision: crypto.randomUUID() }
    : record;

/** Stop is local, even if the MCP client or guard is offline. Invalidate pending grants too. */
export const clearGrant = Effect.fn("connect.clearGrant")(function* clearGrant(
  server: string
) {
  if (!server.startsWith("cloudflare-")) {
    return;
  }
  const changed = yield* mcpAccounts.modify(server, (record) =>
    Option.some(withoutGrant(record))
  );
  if (Option.isNone(changed) && Option.isSome(yield* mcpAccounts.get(server))) {
    return yield* refused("grant_changed");
  }
});
