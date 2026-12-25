// A stand-in for iii's mcp-client and agent-guard, for testing what connect does with an MCP
// server's accounts (`connect/testing`): mcp-client's servers, the entries it keeps
// for a calling worker (managed::put, managed::remove, managed::list, managed::binding, answering a failure as
// { error: { code } }), checking an entry, approving one by name and fingerprint, its sign-in and
// sign-out, and agent-guard's deny list. Shaped from the interface agreed with the mcp-client side
// (callees.ts) and agent-guard's own contract. `intercept` records every call connect sends, the
// engine's own state calls aside, and makes mcp-client stopped, too old for managed entries, or a
// function down or answering an error code, as a test asks.
import { isDeepStrictEqual } from "node:util";

import { status as guardStatus } from "agent-guard/contracts";
import { Effect, Option } from "effect";
import { CallFailed, CurrentInvocation, implement, serve } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";

import {
  mcpConfigValidate,
  mcpLoginSignOut,
  mcpLoginStart,
  mcpManagedBinding,
  mcpManagedList,
  mcpManagedPut,
  mcpManagedRemove,
  mcpServersApprove,
  mcpServersCheck,
  mcpServersList,
} from "../callees.ts";
import type { McpEntry, McpManagedCode } from "../callees.ts";
import { fingerprintOf, loginUrl, stale } from "./mcp-oauth.ts";

export { fingerprintOf } from "./mcp-oauth.ts";

/** One server of the stand-in's mcp-client. */
export interface StandInServer {
  readonly entry: typeof McpEntry.Type;
  readonly fingerprint: string;
  state: string;
  /** When it got into that state, in milliseconds, as a current mcp-client says. */
  since?: number;
  /** What its server answers a check: that it takes the sign-in, unless a test says otherwise. */
  answer?: typeof mcpServersCheck.output.Type;
  /** Set a fresh generation with state ready to simulate a completed sign-in. */
  generation?: string;
  /** The worker the entry is kept for; none for one set up by hand. */
  readonly managedBy?: string;
  /** The fingerprint it was approved at, once approved. */
  approved?: string;
}

/**
 * How a call goes wrong: mcp-client's error code, no answer at all (down), or an error code this
 * connect does not know (undecodable).
 */
export type Break =
  | typeof McpManagedCode.Type
  | "unresponsive"
  | "down"
  | "missing"
  | "undecodable";

/** What the stand-in holds, which a test reads and changes. */
export interface McpClientWorld {
  readonly servers: Map<string, StandInServer>;
  /** Omitted for a client that supports bare OAuth only. */
  templates?: readonly {
    readonly prefix: string;
    readonly entry: typeof McpEntry.Type;
  }[];
  /** What the issuer offers, independently of the operator's template. */
  advertisedScopes?: readonly string[];
  /** A different authorization response to check what Connect hands to the page. */
  authorizeUrl?: string;
  /** Names a hand-made entry collides with while mcp-client keeps them for a worker. */
  readonly conflicts: Set<string>;
  /** agent-guard's deny list, its mode, and what it opens only when marked read-only. */
  deny: string[];
  guardMode: "list" | "default_deny";
  readOnlyOnly: string[];
  hooked: boolean;
  /** Whether mcp-client runs: when not, every mcp-client::* call finds no function. */
  running: boolean;
  /** Whether mcp-client keeps entries for workers: when not, managed::* find no function. */
  managed: boolean;
  /** Calls that go wrong, by function id. */
  readonly breaks: Map<string, Break>;
  /** Where login::start sends the person; the entry's own origin when unset. */
  authorizeOrigin?: string;
  /** Where each server's sign-in was told to send its tab back to (return_to). */
  readonly returns: Map<string, string>;
  /** Every function connect called, in order, besides iii's state worker. */
  readonly calls: string[];
  /** Every approval asked, as `<server> <fingerprint>`. */
  readonly approvals: string[];
  /** Runs once an entry is put, before the answer: to change what mcp-client holds meanwhile. */
  onPut?: (server: string) => void;
  /** Whether managed::remove answers removed but keeps the entry, as if it came back. */
  keepOnRemove: boolean;
}

/** An entry set up by hand in the stand-in's mcp-client, at this address. */
export const setUpByHand = (
  world: McpClientWorld,
  server: string,
  url: string,
  state = "ready"
) => {
  const entry = {
    auth: { type: "oauth" as const },
    type: "http" as const,
    url,
  };
  world.servers.set(server, {
    entry,
    fingerprint: fingerprintOf(entry),
    state,
  });
};

const fail = (code: string, functionId: string) =>
  new CallFailed({ code, functionId, message: `${functionId}: ${code}` });

/** The worker that called, as the engine names it; none outside an invocation. */
const callerOf = CurrentInvocation.pipe(
  Effect.map((invocation) => invocation?.caller?.worker)
);

const managedError = (code: typeof McpManagedCode.Type) => ({
  error: { code },
});

const selectedName = (
  world: McpClientWorld,
  input: typeof mcpLoginStart.input.Type
) => {
  if ("server" in input) {
    return input.server;
  }
  const name = input.manual_server;
  const entry = world.servers.get(name);
  if (
    !entry ||
    entry.managedBy !== undefined ||
    world.conflicts.has(name) ||
    entry.approved !== entry.fingerprint ||
    entry.fingerprint !== input.manual_fingerprint ||
    entry.state === "disabled" ||
    entry.state === "unapproved"
  ) {
    throw new Error("Manual entry unavailable or changed");
  }
  return name;
};

const handlers = (world: McpClientWorld) =>
  serve(
    implement(mcpConfigValidate, ({ mcpServers }) =>
      Effect.succeed({
        servers: Object.fromEntries(
          Object.entries(mcpServers).map(([name, entry]) => [
            name,
            entry.url.startsWith("https://")
              ? { errors: [], fingerprint: fingerprintOf(entry), ok: true }
              : { errors: ["url must be https"], ok: false },
          ])
        ),
      })
    ),
    implement(mcpManagedPut, ({ entry, fingerprint, server }) =>
      Effect.gen(function* managedPut() {
        const caller = yield* callerOf;
        if (caller === undefined) {
          return managedError("NOT_OWNER");
        }
        if (fingerprint !== fingerprintOf(entry)) {
          return managedError("FINGERPRINT_MISMATCH");
        }
        const template = world.templates?.find(({ prefix }) =>
          server.startsWith(prefix)
        );
        if (
          world.templates === undefined
            ? !isDeepStrictEqual(entry.auth, { type: "oauth" })
            : !isDeepStrictEqual(template?.entry, entry)
        ) {
          return managedError("INVALID_ENTRY");
        }
        const there = world.servers.get(server);
        if (there !== undefined) {
          if (there.managedBy === undefined || world.conflicts.has(server)) {
            return managedError("MANUAL_CONFLICT");
          }
          if (there.managedBy !== caller) {
            return managedError("NOT_OWNER");
          }
          if (there.fingerprint === fingerprint) {
            return { created: false, fingerprint, server };
          }
          if (!stale(world, server, there)) {
            return managedError("FINGERPRINT_MISMATCH");
          }
        }
        world.servers.set(server, {
          entry,
          fingerprint,
          managedBy: caller,
          state: "unapproved",
        });
        world.onPut?.(server);
        return { created: there === undefined, fingerprint, server };
      })
    ),
    implement(mcpManagedRemove, ({ fingerprint, server }) =>
      Effect.gen(function* managedRemove() {
        const caller = yield* callerOf;
        const there = world.servers.get(server);
        if (there === undefined) {
          return { removed: false };
        }
        if (there.managedBy === undefined || world.conflicts.has(server)) {
          return managedError("MANUAL_CONFLICT");
        }
        if (there.managedBy !== caller) {
          return managedError("NOT_OWNER");
        }
        if (there.fingerprint !== fingerprint) {
          return managedError("FINGERPRINT_MISMATCH");
        }
        // Signs out first, then forgets the entry and its approval.
        there.state = "needs_login";
        if (!world.keepOnRemove) {
          world.servers.delete(server);
        }
        return { removed: true };
      })
    ),
    implement(mcpManagedBinding, ({ server }) =>
      Effect.gen(function* binding() {
        const caller = yield* callerOf;
        const entry = world.servers.get(server);
        if (!entry || caller === undefined || caller !== entry.managedBy) {
          return managedError("NOT_OWNER");
        }
        if (world.conflicts.has(server)) {
          return managedError("MANUAL_CONFLICT");
        }
        if (stale(world, server, entry)) {
          return managedError("INVALID_ENTRY");
        }
        const signed =
          entry.state === "ready" && entry.generation !== undefined;
        return {
          server,
          fingerprint: entry.fingerprint,
          generation: signed ? (entry.generation ?? null) : null,
          identity: null,
          signed_in: signed,
        };
      })
    ),
    implement(mcpManagedList, () =>
      Effect.gen(function* managedListed() {
        const caller = yield* callerOf;
        const servers = [];
        for (const [name, server] of world.servers) {
          if (caller !== undefined && server.managedBy === caller) {
            const row = {
              conflict: world.conflicts.has(name),
              fingerprint: server.fingerprint,
              server: name,
            };
            servers.push(
              world.templates === undefined
                ? row
                : { ...row, stale: stale(world, name, server) }
            );
          }
        }
        return world.templates === undefined
          ? { servers }
          : { servers, templates: world.templates };
      })
    ),
    implement(mcpServersList, () =>
      Effect.succeed({
        servers: [...world.servers].map(([name, { since, state }]) => {
          const row = { name, stage: null, state };
          return since === undefined ? row : { ...row, since };
        }),
      })
    ),
    implement(mcpServersCheck, (input) => {
      const there = world.servers.get(selectedName(world, input));
      if (there === undefined) {
        return Effect.die(new Error("no such server"));
      }
      const answer = there.answer ?? {
        outcome: "answered",
        retry_after_secs: null,
      };
      // Of all answers only this one changes the entry, as in mcp-client.
      if (answer.outcome === "sign_in_refused") {
        there.state = "needs_login";
      }
      return Effect.succeed(answer);
    }),
    implement(mcpServersApprove, ({ fingerprint, server }) =>
      Effect.sync(() => {
        world.approvals.push(`${server} ${fingerprint}`);
        const there = world.servers.get(server);
        if (there === undefined || there.fingerprint !== fingerprint) {
          return { approved: false };
        }
        there.approved = fingerprint;
        if (there.state === "unapproved") {
          there.state = "needs_login";
        }
        return { approved: true };
      })
    ),
    implement(mcpLoginStart, (input) => {
      const server = selectedName(world, input);
      const there = world.servers.get(server);
      if (there?.approved === undefined) {
        return Effect.die(new Error(`${server} is not approved`));
      }
      const url = loginUrl(world, server, there);
      if (url === undefined) {
        return Effect.die(new Error("Sign-in refused by mcp-client"));
      }
      if ("return_to" in input && input.return_to !== undefined) {
        world.returns.set(server, input.return_to);
      }
      return Effect.succeed({
        authorize_url: url,
        expires_at: 600_000,
        redirect_uri: "http://127.0.0.1:3111/mcp-client/oauth/callback",
      });
    }),
    implement(mcpLoginSignOut, (input) => {
      const server = selectedName(world, input);
      const there = world.servers.get(server);
      if (there === undefined) {
        return Effect.die(new Error(`${server} is not there`));
      }
      // The session goes; the entry and its approval stay.
      delete there.generation;
      there.state = "needs_login";
      return Effect.succeed({ state: there.state });
    }),
    implement(guardStatus, () =>
      Effect.succeed({
        deny: world.deny,
        hooked: world.hooked,
        mode: world.guardMode,
        observers: world.hooked ? 1 : 0,
        ownSessionReads: [],
        readOnlyOnly: world.readOnlyOnly,
        registry_loaded: true,
        trustedMcpServers: [],
        unclassified: 0,
      })
    )
  );

/** Whether a call is to iii's own state worker, which the stand-in leaves alone and records not. */
const ofState = (functionId: string) => functionId.startsWith("state::");

/**
 * The stand-in: its world, the layer serving its functions, and the intercept a test layer runs
 * around every call (testLayer's `intercept`), which records connect's calls and applies the
 * world's stopped, too-old and broken functions.
 */
export const mcpClientStandIn = (
  start: Partial<Pick<McpClientWorld, "deny" | "managed" | "running">> = {}
) => {
  const world: McpClientWorld = {
    approvals: [],
    returns: new Map(),
    breaks: new Map(),
    calls: [],
    conflicts: new Set(),
    deny: start.deny ?? [],
    guardMode: "list",
    readOnlyOnly: [],
    hooked: true,
    keepOnRemove: false,
    managed: start.managed ?? true,
    running: start.running ?? true,
    servers: new Map(),
  };
  const intercept: NonNullable<TestLayerOptions["intercept"]> = (
    { functionId },
    proceed
  ) => {
    if (ofState(functionId)) {
      return proceed;
    }
    world.calls.push(functionId);
    const ofMcpClient = functionId.startsWith("mcp-client::");
    if (
      ofMcpClient &&
      (!world.running ||
        (!world.managed && functionId.startsWith("mcp-client::managed::")))
    ) {
      return Effect.fail(fail("function_not_found", functionId));
    }
    const broken = Option.fromNullishOr(world.breaks.get(functionId));
    if (Option.isNone(broken)) {
      return proceed;
    }
    if (broken.value === "missing") {
      return Effect.fail(fail("function_not_found", functionId));
    }
    if (broken.value === "unresponsive") {
      return Effect.never;
    }
    if (broken.value === "down") {
      return Effect.fail(fail("TIMEOUT", functionId));
    }
    // A code the caller's contract does not list: its call fails to decode the answer.
    return Effect.succeed(
      broken.value === "undecodable"
        ? { error: { code: "SOMETHING_NEW" } }
        : managedError(broken.value)
    );
  };
  return { intercept, layer: handlers(world), world };
};
