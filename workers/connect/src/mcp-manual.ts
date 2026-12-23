// mcp-client alone owns the configuration, browser callback and credentials. A manual
// action never falls back to a name-only call, even if the client restarts mid-request.
import { Effect, Option } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { publicAddress, safeAddress } from "./addresses.ts";
import {
  mcpLoginSignOut,
  mcpLoginStart,
  mcpServersReconnect,
} from "./callees.ts";
import { mcpAccountsManage } from "./contracts.ts";
import { mcpAccounts } from "./mcp-account-records.ts";
import { mcpChecks, mcpSigningIn } from "./mcp-checks.ts";
import { refused } from "./mcp-client-calls.ts";
import { inventory } from "./mcp-inventory.ts";
import { servedBy } from "./redirects.ts";

const nativeCallback = (address: string | undefined): address is string => {
  if (address === undefined || !safeAddress(address)) {
    return false;
  }
  const url = new URL(address);
  return address === `${url.origin}/mcp-client/oauth/callback`;
};

const canOpen = (
  address: string,
  redirect: string,
  origin: string | undefined
) => {
  if (!safeAddress(address) || address.includes("#")) {
    return false;
  }
  // Never send the browser to another private host on a remote issuer's word.
  const url = new URL(address);
  if (
    url.username ||
    url.password ||
    (url.origin !== origin && !publicAddress(address, false))
  ) {
    return false;
  }
  const { searchParams } = url;
  const exact = (key: string, expected: string) =>
    searchParams.getAll(key).length === 1 && searchParams.get(key) === expected;
  return (
    exact("redirect_uri", redirect) &&
    exact("response_type", "code") &&
    ![
      "access_token",
      "refresh_token",
      "id_token",
      "client_secret",
      "code",
    ].some((key) => searchParams.has(key))
  );
};

const targets = {
  sign_in: mcpLoginStart.id,
  sign_out: mcpLoginSignOut.id,
  reconnect: mcpServersReconnect.id,
};

export const mcpAccountsManageLive = implement(
  mcpAccountsManage,
  ({ action, server, revision }) =>
    Effect.gen(function* manageManual() {
      const log = yield* EvlogLogger;
      log.set({ connect: { mcp_action: action } });
      const { manual, listed, redirect } = yield* inventory;
      if (Option.isNone(listed)) {
        return yield* refused("cant_check");
      }
      const current = manual.get(server);
      if (!current || current.row.revision !== revision) {
        return yield* refused("changed");
      }
      const { row, fingerprint } = current;
      if (fingerprint === undefined || !row.actions.includes(action)) {
        const reason = row.blocked;
        return yield* refused(
          reason === undefined || reason === "conflict" ? "refused" : reason
        );
      }
      // A malformed saved record is missing from the listing. Never treat that as free.
      if ((yield* mcpAccounts.read(server))._tag !== "absent") {
        return yield* refused("cant_check");
      }
      const owner = yield* servedBy(targets[action], true);
      if (Option.getOrUndefined(owner) !== "mcp-client") {
        return yield* refused("cant_check");
      }
      const input = { manual_server: server, manual_fingerprint: fingerprint };
      if (action === "sign_in") {
        if (!nativeCallback(redirect)) {
          return yield* refused("sign_in_unavailable");
        }
        const started = yield* call(mcpLoginStart, input).pipe(
          Effect.mapError(() => refused("sign_in_unavailable"))
        );
        if (
          started.redirect_uri !== redirect ||
          !canOpen(started.authorize_url, redirect, current.origin)
        ) {
          return yield* refused("sign_in_unavailable");
        }
        yield* mcpSigningIn(server);
        return { authorize_url: started.authorize_url };
      }
      const result = yield* (
        action === "sign_out"
          ? call(mcpLoginSignOut, input)
          : call(mcpServersReconnect, input)
      ).pipe(Effect.mapError(() => refused("refused")));
      if (action === "sign_out") {
        if (result.state !== "needs_login") {
          return yield* refused("cant_check");
        }
        yield* mcpChecks.remove(server);
      }
      return {};
    })
);
