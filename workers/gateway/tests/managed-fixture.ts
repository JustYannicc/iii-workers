import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { connect } from "node:net";

import { onTestFinished } from "vitest";

import { peerPolicy } from "../src/managed/access-limits.ts";
import { managedListener } from "../src/managed/door.ts";
import type { Target } from "../src/managed/exchange.ts";
import { listenOn } from "./door-fixture.ts";

// Stand in only for opening a verified connection. Node handles both HTTP
// endpoints and any upgrade, using fresh loopback sockets.
export const fixture = async (worker: Server, env: NodeJS.ProcessEnv = {}) => {
  const door = createServer();
  const upstream = await listenOn(worker);
  const records: object[] = [];
  let attempts = 0;
  const state = { ready: true, reachable: true };
  const target: Target = {
    ready: async () => await Promise.resolve(state.ready),
    connect: async () => {
      attempts += 1;
      if (!state.reachable) {
        throw new Error("Test peer unavailable");
      }
      const socket = connect(upstream, "127.0.0.1").pause();
      await once(socket, "connect");
      return socket;
    },
    connectMs: 2000,
    idleMs: 5000,
    totalMs: 10_000,
  };
  managedListener(
    peerPolicy(env),
    () => target,
    (event) => {
      records.push(event);
    }
  )(door);
  onTestFinished(() => {
    for (const server of [door, worker]) {
      server.close();
      server.closeAllConnections();
    }
  });
  const port = await listenOn(door);
  const raw = async (message: string) => {
    const socket = connect(port, "127.0.0.1");
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    socket.write(message);
    try {
      await once(socket, "end");
      return Buffer.concat(chunks).toString();
    } finally {
      socket.destroy();
    }
  };
  return {
    port,
    records,
    raw,
    state,
    get attempts() {
      return attempts;
    },
    get: async (path: string, init?: RequestInit) =>
      await fetch(`http://127.0.0.1:${port}${path}`, init),
  };
};
