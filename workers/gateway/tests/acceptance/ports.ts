import { once } from "node:events";
import { createServer } from "node:net";

import type { Host, Instance, Inventory, Kind, Listener } from "./instances.ts";
import { checkListener } from "./lsof.ts";
import type { State } from "./lsof.ts";
import type { WorkerExit } from "./scratch.ts";

export type Probe = (host: Host, port: number) => State | Promise<State>;

const bindPort: Probe = async (host, port) => {
  const server = createServer((client) => {
    client.destroy();
  });
  try {
    server.listen({ host, port, exclusive: true });
    await once(server, "listening");
    await server[Symbol.asyncDispose]();
    return "free";
  } catch (error) {
    return error instanceof Error &&
      "code" in error &&
      error.code === "EADDRINUSE"
      ? "occupied"
      : "inconclusive";
  }
};

export const probePort = async (
  host: Host,
  port: number,
  inspect: (port: number) => State | Promise<State> = checkListener
): Promise<State> => {
  // Release our own listener before checking across all interfaces.
  const bind = await bindPort(host, port);
  const listening = await inspect(port);
  if (bind === "inconclusive" || listening === "inconclusive") {
    return "inconclusive";
  }
  return bind === "free" && listening === "free" ? "free" : "occupied";
};

interface Endpoint {
  pid: number;
  nonce: string;
  kind: Kind;
  host: Host;
  port: number;
  state: State;
}

const kinds = ["socks", "http"] as const;

export const probeListeners = async (entries: Instance[], probe: Probe) => {
  // Share one bind per address. A receipt first seen after these probes
  // cannot inherit a result, even when it reports the same address.
  const probes = new Map<string, ReturnType<Probe>>();
  const results = new Map<Listener, State>();
  await Promise.all(
    entries.flatMap((entry) =>
      kinds.map(async (kind) => {
        const listener = entry[kind];
        if (listener) {
          const { host, port } = listener;
          const key = `${host}:${port}`;
          const result = probes.get(key) ?? probe(host, port);
          probes.set(key, result);
          results.set(listener, await result);
        }
      })
    )
  );
  return results;
};

export const portResults = (
  entries: Instance[],
  httpRequired: boolean,
  results: ReadonlyMap<Listener, State>
) => {
  const daemon: Endpoint[] = [];
  const instances = entries.map((entry) => {
    const { pid, nonce, heartbeat, revoked, fault } = entry;
    const check = (kind: Kind) => {
      const listener = entry[kind];
      if (!listener) {
        return "missing";
      }
      const { host, port } = listener;
      const state = results.get(listener) ?? "inconclusive";
      daemon.push({ pid, nonce, kind, host, port, state });
      return state;
    };
    const socks = check("socks");
    const http = check("http");
    return {
      pid,
      nonce,
      heartbeat,
      revoked,
      fault,
      intended: {
        socks: entry.intents.has("socks"),
        http: entry.intents.has("http"),
      },
      listened: { socks: Boolean(entry.socks), http: Boolean(entry.http) },
      endpoints: { socks: entry.socks ?? null, http: entry.http ?? null },
      socks,
      http: httpRequired ? http : "disabled",
    };
  });
  return { daemon, instances };
};

export interface Receipt {
  verdict: string;
  lsofPath: string | null;
  revocationError?: string;
  unreadable: boolean;
  vanished: string[];
  worker: WorkerExit;
  pidfile: ReturnType<Inventory["evidence"]>;
  instances: ReturnType<typeof portResults>["instances"];
  ports: {
    worker: { port: number; state: State };
    daemon: Endpoint[];
  };
}

export const portsFree = ({ ports, instances }: Receipt) =>
  ports.worker.state === "free" &&
  instances.length > 0 &&
  instances.every(
    ({ socks, http, listened }) =>
      socks === "free" &&
      (http === "free" || (http === "disabled" && !listened.http))
  );
