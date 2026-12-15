// One app's MCP endpoint: stateless Streamable HTTP (a POST in, one JSON answer out). The app's
// functions are read from the engine on every request, so a worker that comes or goes shows
// without a restart; rpc.ts answers each JSON-RPC message.
import { randomUUID } from "node:crypto";

import { Clock, Config, Duration, Effect, Exit } from "effect";
import {
  call,
  callerIs,
  CurrentInvocation,
  EvlogLogger,
  implement,
} from "iii-effect";

import { SESSION_PREFIX } from "./admit.ts";
import type { Turn } from "./admit.ts";
import { mcp } from "./contracts.ts";
import { functionsList } from "./engine.ts";
import { offerOfServer, serverOf } from "./mcp-client.ts";
import { isRecord, offerOf } from "./offer.ts";
import { handle } from "./rpc.ts";
import { settings } from "./settings.ts";

/**
 * The worker the door answers, by the engine's name for it: iii's http worker, which runs the
 * route. Set by whoever runs the engine (`MCP_APPS_HTTP_WORKER`), never by a setting, since any
 * worker can write a setting.
 */
const httpWorker = Config.String("MCP_APPS_HTTP_WORKER").pipe(
  Config.withDefault(""),
  Effect.map((named) => (named.trim() === "" ? "http" : named.trim())),
  Effect.orElseSucceed(() => "http")
);

const reply = (status: number, body?: unknown) => ({
  body: body === undefined ? "" : JSON.stringify(body),
  headers: body === undefined ? [] : ["Content-Type: application/json"],
  status_code: status,
});

/**
 * A request from a browser page is refused unless a person listed its origin. MCP hosts that call
 * from their own process send no origin. No page is trusted for running on this machine: a view
 * runs in a sandbox that is often on a localhost origin, and a view may declare the door's
 * address as one it reaches, so trusting localhost would let a view call any app's address
 * itself, past the MCP host.
 */
const originAllowed = (
  headers: Readonly<Record<string, string | readonly string[]>>,
  allowed: readonly string[]
) => {
  const { origin } = headers;
  return (
    origin === undefined ||
    (typeof origin === "string" && allowed.includes(origin))
  );
};

export const mcpLive = implement(mcp, (request) =>
  Effect.gen(function* door() {
    // The request's one deadline starts when it arrives: every hook and call of it, in every
    // message of a batch, shares it.
    const arrived = yield* Clock.currentTimeMillis;
    const log = yield* EvlogLogger;
    const app = request.path_params.app ?? "";
    log.set({ door: { app } });
    // An app's functions see the door as their caller. So the door answers the http worker only:
    // another worker or `iii call` handing it a request would otherwise relay through the door.
    const http = yield* httpWorker;
    const invoked = (yield* CurrentInvocation) !== undefined;
    if (!invoked || !(yield* callerIs((worker) => worker === http))) {
      log.set({ door: { refused: "caller" } });
      return reply(403, {
        error: `the door answers iii's ${http} worker only: reach it over HTTP`,
      });
    }
    const current = yield* settings.get;
    if (!originAllowed(request.headers, current.origins)) {
      log.set({ door: { refused: "origin" } });
      return reply(403, { error: "this page may not use the door" });
    }
    // An app a person closed has no address, whatever the engine says of it.
    if (current.closedApps.includes(app)) {
      log.set({ door: { refused: "closed" } });
      return reply(404, { error: `${app} offers no views through the door` });
    }
    // mcp-client's servers are reached one at a time, never all at once under its own name,
    // where one server's view could call another's tools.
    if (app === current.mcpClient) {
      log.set({ door: { refused: "mcp-client" } });
      return reply(404, {
        error: `${app}'s servers each have an address of their own: mcp::<server>`,
      });
    }
    // An MCP server through mcp-client: closed until a person opens it, and closed with
    // mcp-client itself.
    const server = serverOf(app);
    if (
      server !== undefined &&
      (!current.openServers.includes(server) ||
        current.closedApps.includes(current.mcpClient))
    ) {
      log.set({ door: { refused: "server not opened" } });
      return reply(404, {
        error: `${app} is not offered: a person opens it by adding ${server} to the door's openServers`,
      });
    }
    // Read once per request, and reused by every message of it.
    const offer = yield* Effect.cached(
      call(functionsList, {
        include_internal: true,
        worker: server === undefined ? app : current.mcpClient,
      }).pipe(
        Effect.map(({ functions }) =>
          server === undefined
            ? offerOf(app, functions)
            : offerOfServer(server, functions)
        ),
        Effect.tap((read) =>
          read.left.length === 0
            ? Effect.void
            : Effect.sync(() => {
                log.set({ door: { left: read.left } });
              })
        )
      )
    );
    // An app with nothing for the door has no address. When the engine cannot be read, each
    // message says so instead.
    const listed = yield* Effect.exit(offer);
    if (Exit.isSuccess(listed) && listed.value.tools.size === 0) {
      log.set({ door: { refused: "no views" } });
      return reply(404, {
        error:
          server === undefined
            ? `${app} offers no views through the door`
            : `${app} has no tools: is ${current.mcpClient} running, and ${server} connected?`,
      });
    }
    const { body } = request;
    if (body === null || typeof body !== "object") {
      return reply(400, {
        error: { code: -32_700, message: "Parse error" },
        id: null,
        jsonrpc: "2.0",
      });
    }
    // The door's own session for the hooks, one per request, and the request's deadline.
    const turn: Turn = {
      budget: Duration.seconds(current.callTimeoutSeconds),
      deadline: arrived + current.callTimeoutSeconds * 1000,
      hook: Duration.seconds(current.hookTimeoutSeconds),
      session: `${SESSION_PREFIX}${randomUUID()}`,
    };
    const messages: readonly unknown[] = Array.isArray(body) ? body : [body];
    if (messages.length === 0) {
      return reply(400, {
        error: { code: -32_600, message: "Invalid Request" },
        id: null,
        jsonrpc: "2.0",
      });
    }
    log.set({
      door: {
        methods: messages.map((message) =>
          isRecord(message) ? String(message.method) : "?"
        ),
      },
    });
    const answers = (yield* Effect.all(
      messages.map((message) => handle(app, offer, message, turn)),
      // JSON-RPC lets a batch be answered in any order; its answers keep the batch's order.
      { concurrency: 4 }
    )).filter((answered) => answered !== undefined);
    if (answers.length === 0) {
      return reply(202);
    }
    return reply(200, Array.isArray(body) ? answers : answers[0]);
  })
);
