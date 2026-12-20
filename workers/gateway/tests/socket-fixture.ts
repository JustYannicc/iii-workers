import { once } from "node:events";
import type { IncomingMessage } from "node:http";

import type { TestContext } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { setUp } from "./relay-fixtures.ts";

export const key = "synthetic-client";
export const sockets = async (ctx: TestContext, totalMs?: number) => {
  const { proxy, doorPort, close, facts, preparations, errors } = await setUp(
    (_req, res) => {
      res.writeHead(404).end();
    },
    totalMs
  );
  const server = new WebSocketServer({
    server: proxy,
    perMessageDeflate: true,
  });
  const clients: WebSocket[] = [];
  ctx.onTestFinished(() => {
    for (const ws of [...server.clients, ...clients]) {
      ws.terminate();
    }
    server.close();
    close();
  });
  const open = async (priority = "high") => {
    const peer = Promise.withResolvers<{
      ws: WebSocket;
      req: IncomingMessage;
    }>();
    server.once("connection", (ws, req) => {
      peer.resolve({ ws, req });
    });
    const client = new WebSocket(
      `ws://127.0.0.1:${doorPort}/v1/responses?version=test`,
      {
        headers: {
          authorization: `Bearer ${key}`,
          "session-id": "s-1",
          "x-codex-turn-state": "state",
          "x-signalbox-priority": priority,
          "x-signalbox-box": "Test-1.box",
          "x-other": "unlisted",
        },
      }
    );
    clients.push(client);
    await once(client, "open");
    const { ws: upstream, req } = await peer.promise;
    return { client, upstream, req };
  };
  return { facts, preparations, errors, open };
};
