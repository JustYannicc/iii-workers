// The calls connect makes for an MCP server's accounts, each turned into what connect decides on:
// mcp-client's servers and the entries it keeps for connect, a check of one entry, approving it,
// its sign-in and sign-out, and whether agent-guard holds agents back from its tools. Nothing here
// calls an mcp::* tool, a secrets::* function or configuration::*; mcp-client keeps every credential.
import { status as guardStatus } from "agent-guard/contracts";
import { Effect, Option } from "effect";
import { call } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import {
  mcpConfigValidate,
  mcpLoginSignOut,
  mcpLoginStart,
  mcpManagedBinding,
  mcpManagedList,
  mcpManagedPut,
  mcpManagedRemove,
  mcpServersApprove,
  mcpServersList,
} from "./callees.ts";
import type { McpEntry, McpManagedCode } from "./callees.ts";
import { McpAccountRefused } from "./contracts.ts";
import type { McpAccountWhy, McpRemovalStep } from "./contracts.ts";

/** A refusal of connect's, by its code. */
export const refused = (code: McpAccountWhy, step?: McpRemovalStep) =>
  new McpAccountRefused(step === undefined ? { code } : { code, step });

/**
 * A call that did not answer: a mcp-client without the managed entries (function_not_found on a
 * managed::* function) is unsupported; an answer that does not decode, such as an error code this
 * connect does not know, is a refusal that changes nothing; anything else is mcp-client that
 * could not be checked.
 */
const unanswered = (managed: boolean) => (failure: CallFailed) => {
  if (managed && failure.code === "function_not_found") {
    return refused("unsupported");
  }
  return failure.code === "invalid_output"
    ? refused("refused")
    : refused("cant_check");
};

/** What mcp-client's error code on a managed::* call means here. */
const WHY: Readonly<Record<typeof McpManagedCode.Type, McpAccountWhy>> = {
  FINGERPRINT_MISMATCH: "changed",
  INVALID_ENTRY: "refused",
  MANUAL_CONFLICT: "set_up_by_hand",
  // mcp-client does not count connect among the workers it keeps entries for: its settings do not
  // name connect, or the engine did not know connect yet. Never retried; nothing changes.
  NOT_OWNER: "not_managing",
  UNAVAILABLE: "cant_check",
};

/** A managed::* answer: its success, or connect's refusal for the code mcp-client answered. */
const answered = <A extends object>(
  answer: A | { readonly error: { readonly code: typeof McpManagedCode.Type } }
): Effect.Effect<A, McpAccountRefused> =>
  "error" in answer
    ? Effect.fail(refused(WHY[answer.error.code]))
    : Effect.succeed(answer);

/** One entry mcp-client keeps for connect. */
export interface Managed {
  readonly server: string;
  readonly fingerprint: string;
  readonly conflict: boolean;
  readonly stale?: boolean;
}

/** The entries mcp-client keeps for connect. */
export const managedSnapshot = call(mcpManagedList, {}).pipe(
  Effect.mapError(unanswered(true)),
  Effect.flatMap(answered)
);

export const managedList = managedSnapshot.pipe(
  Effect.map(({ servers }): readonly Managed[] => servers)
);

/** The current sign-in belongs to the exact entry connect added. */
export const signedBinding = (server: string, fingerprint: string) =>
  call(mcpManagedBinding, { server }).pipe(
    Effect.mapError(unanswered(true)),
    Effect.flatMap(answered),
    Effect.flatMap((live) =>
      live.signed_in &&
      live.server === server &&
      live.fingerprint === fingerprint &&
      live.generation !== undefined &&
      live.generation !== null
        ? Effect.succeed({
            fingerprint: live.fingerprint,
            generation: live.generation,
            identity: live.identity,
          })
        : Effect.fail(refused("grant_changed"))
    )
  );

/** Every server mcp-client has, by name, with its state. */
export const serversList = call(mcpServersList, {}).pipe(
  Effect.mapError(unanswered(false)),
  Effect.map(
    ({ servers }) =>
      new Map(servers.map((server) => [server.name, server.state] as const))
  )
);

/**
 * The fingerprint mcp-client gives exactly this entry under this name, checked without keeping it:
 * one it does not take, or answers no fingerprint for, is refused.
 */
export const validated = (server: string, entry: typeof McpEntry.Type) =>
  call(mcpConfigValidate, { mcpServers: { [server]: entry } }).pipe(
    Effect.mapError(unanswered(false)),
    Effect.flatMap(({ servers }) => {
      const checked = servers[server];
      return checked?.ok === true && checked.fingerprint !== undefined
        ? Effect.succeed(checked.fingerprint)
        : Effect.fail(refused("refused"));
    })
  );

/** mcp-client keeps the entry for connect, at exactly this fingerprint: whether it is a new one. */
export const put = (
  server: string,
  entry: typeof McpEntry.Type,
  fingerprint: string
) =>
  call(mcpManagedPut, { entry, fingerprint, server }).pipe(
    Effect.mapError(unanswered(true)),
    Effect.flatMap(answered),
    Effect.flatMap((kept) =>
      kept.server === server && kept.fingerprint === fingerprint
        ? Effect.succeed({ created: kept.created })
        : Effect.fail(refused("changed"))
    )
  );

/** mcp-client signs the entry out and removes it; one already gone answers removed: false. */
export const removeManaged = (server: string, fingerprint: string) =>
  call(mcpManagedRemove, { fingerprint, server }).pipe(
    Effect.mapError(unanswered(true)),
    Effect.flatMap(answered),
    Effect.asVoid
  );

/** mcp-client approves the entry under this name at exactly this fingerprint. */
export const approve = (server: string, fingerprint: string) =>
  call(mcpServersApprove, { fingerprint, server }).pipe(
    Effect.mapError(unanswered(false)),
    Effect.flatMap(({ approved }) =>
      approved ? Effect.void : Effect.fail(refused("refused"))
    )
  );

/**
 * mcp-client starts the entry's sign-in: the address the person opens. Its tab comes back to
 * `returnTo` when mcp-client was told it may send one there; another client ignores it.
 */
export const loginStart = (server: string, returnTo: string) =>
  call(mcpLoginStart, { return_to: returnTo, server }).pipe(
    Effect.map(({ authorize_url: url }) => url),
    Effect.tapError(({ code }) =>
      Effect.logWarning(
        `mcp-client did not start the sign-in (${code}); if none start, its III_MCP_CLIENT_RETURN_URL may not be connect's callback`
      )
    ),
    Effect.mapError(() => refused("sign_in_unavailable"))
  );

/** mcp-client signs the entry out: its state after. */
export const signOut = (server: string) =>
  call(mcpLoginSignOut, { server }).pipe(
    Effect.map(({ state }) => state),
    Effect.mapError(unanswered(false))
  );

/**
 * agent-guard's status, for guardCovers (mcp-guard.ts) to decide on; none when agent-guard did
 * not answer, which approves nothing.
 */
export const guardAnswer = call(guardStatus, {}).pipe(
  Effect.map(Option.some),
  // Swallowed on purpose: agent-guard away reads as not known, which approves nothing.
  Effect.orElseSucceed(() => Option.none<typeof guardStatus.output.Type>())
);

/**
 * What of mcp-client's events may change an account's row. It also tells of each line a server
 * writes to stderr, up to once a second for each server, which changes none.
 */
export const mcpServersChanged = {
  filters: { "input.kind": { $in: ["login", "process", "state", "tools"] } },
  function_id: "mcp-client::on-servers-changed",
};

/** That a sign-in began or ended there, on mcp-client's own page too. */
export const mcpLoginsChanged = {
  capture: ["input"],
  filters: { "input.kind": "login" },
  function_id: "mcp-client::on-servers-changed",
} as const;
