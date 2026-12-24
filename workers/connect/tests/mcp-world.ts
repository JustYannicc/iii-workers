// One world for an MCP server's accounts: connect with memory for the engine, the declarations
// whoever runs the engine gave (Cloudflare's MCP server), and the
// stand-in for mcp-client and agent-guard from connect/testing.
import assert from "node:assert/strict";

import { mcpClientStandIn } from "connect/testing";
import type { McpClientWorld } from "connect/testing";
import { Effect, Exit, Layer } from "effect";
import { constVoid } from "effect/Function";
import { implement, serve } from "iii-effect";
import { onTestFinished } from "vitest";

import { workersList } from "../src/callees.ts";
import { McpAccountRefused } from "../src/contracts.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { registerDeclared } from "../src/declared.ts";
import { makeWorld, open } from "./harness.ts";
import type { Intercept, World } from "./harness.ts";

/** What a test's effect may use: everything connect's test world provides. */
type InWorld = Layer.Success<World["layer"]>;

export const MCP_URL = "https://mcp.cloudflare.com/mcp";
export const GLOB = "mcp::cloudflare-*::*";

/** Cloudflare's MCP server, whose accounts are mcp-client entries. */
export const CLOUDFLARE = {
  description: {
    api: { base_url: "https://mcp.cloudflare.com" },
    auth: {
      type: "mcp_client" as const,
      url: MCP_URL,
    },
    id: "cloudflare",
    name: "Cloudflare",
  },
  logo: "cloudflare",
  owner: "mcp-client",
};

export const declarationsOf = (
  entries: readonly unknown[],
  loopback = false
): Declarations => ({
  entries: judge(entries, loopback),
  file: "read",
  loopback,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});

const running = (...names: readonly string[]) =>
  serve(
    implement(workersList, () =>
      Effect.succeed({
        workers: names.map((name) => ({ name, status: "connected" })),
      })
    )
  );

/**
 * A world where connect started with these declarations, mcp-client and agent-guard stood in, and
 * every call connect makes recorded. `run` registers the declarations first, as connect does at
 * start, then runs the test's effect as connect.
 */
export const mcpWorld = (
  options: {
    /** The consoles whoever runs the engine listed. */
    readonly consoles?: readonly string[];
    readonly entries?: readonly unknown[];
    readonly deny?: readonly string[];
    readonly intercept?: Intercept;
    readonly onLog?: (level: string, message: string) => void;
  } = {}
) => {
  const standIn = mcpClientStandIn({ deny: [...(options.deny ?? [GLOB])] });
  const made = makeWorld(
    {
      caller: { worker: "connect" },
      consoles: options.consoles ?? [],
      onLog: options.onLog ?? constVoid,
    },
    (request, proceed) => {
      const send = standIn.intercept(request, proceed);
      return options.intercept?.(request, send) ?? send;
    }
  );
  const opened = open(made);
  onTestFinished(opened.close);
  let declarations = declarationsOf(options.entries ?? [CLOUDFLARE]);
  let registered = false;
  const run = async <A, E>(effect: Effect.Effect<A, E, InWorld>) =>
    await opened.run(
      Effect.gen(function* inWorld() {
        if (!registered) {
          yield* registerDeclared;
          registered = true;
        }
        return yield* effect;
      }).pipe(
        Effect.provideService(Declared, declarations),
        Effect.provide(
          Layer.mergeAll(standIn.layer, running("mcp-client", "connect"))
        )
      )
    );
  return {
    /** Starts connect again with other declarations, keeping what it and mcp-client hold. */
    declare: (entries: readonly unknown[]) => {
      declarations = declarationsOf(entries);
      registered = false;
    },
    made,
    mcp: standIn.world,
    run,
  };
};

/** The refusal an exit failed with. */
export const refusalOf = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.ok(Exit.isFailure(exit), "it went through");
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(failure !== undefined, String(exit.cause));
  const { error } = failure;
  assert.ok(error instanceof McpAccountRefused, String(exit.cause));
  return error;
};

/** connect called no MCP tool, no secrets::* function and nothing of configuration::*. */
export const assertNothingElse = (mcp: McpClientWorld) => {
  for (const id of mcp.calls) {
    assert.doesNotMatch(id, /^(?:mcp::|secrets::|configuration::)/u, id);
  }
};
