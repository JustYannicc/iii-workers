import Path from "node:path";
import type { Duplex } from "node:stream";

import { connectManaged, requirePeerSupport } from "unix-peer";

import { decodeDestinations, destinationsProblem } from "../destinations.ts";
import { gatewayMode } from "../team/config.ts";
import { peerPolicy } from "./access-limits.ts";

// Each call hands over one already verified, paused stream. The relay
// must never create a second connection from a pathname.
export type Connection = Duplex & { readonly bytesWritten: number };
export type Connect = () => Promise<Connection>;

const invalid = () => new Error("Invalid managed gateway configuration");
const decimal = /^[1-9][0-9]*$/u;

const id = (raw: string | undefined) => {
  if (raw === undefined || !decimal.test(raw) || Number(raw) >= 4_294_967_295) {
    throw invalid();
  }
  return Number(raw);
};

const system = {
  check: requirePeerSupport,
  gid: () => process.getegid?.(),
  uid: () => process.getuid?.(),
  effectiveUid: () => process.geteuid?.(),
};

export const startup = (env: NodeJS.ProcessEnv, host = system) => {
  const mode = gatewayMode(env);
  if (mode === "team") {
    throw new Error("The ordinary gateway cannot serve team mode");
  }
  if (mode === "personal") {
    return { page: "personal" } as const;
  }
  const path = env.GATEWAY_MANAGED_SOCKET;
  const localUid = id(env.GATEWAY_MANAGED_LOCAL_UID);
  const expectUid = id(env.GATEWAY_MANAGED_PEER_UID);
  const expectGid = id(env.GATEWAY_MANAGED_PEER_GID);
  const destinations = env.GATEWAY_INSTANCES;
  const console = env.GATEWAY_MANAGED_CONSOLE;
  if (
    path === undefined ||
    !Path.isAbsolute(path) ||
    Path.normalize(path) !== path ||
    path.endsWith("/") ||
    path.includes("\0") ||
    Buffer.byteLength(path) > 107 ||
    localUid === expectUid ||
    host.uid() !== localUid ||
    host.effectiveUid() !== localUid ||
    host.gid() !== expectGid ||
    (console !== undefined && console !== "1") ||
    (destinations !== undefined &&
      (destinationsProblem(destinations) !== null ||
        decodeDestinations(destinations).size !== 0))
  ) {
    throw invalid();
  }
  host.check();
  const connect: Connect = async () =>
    await connectManaged({ path, localUid, expectUid, expectGid });
  return {
    page: "team",
    connect,
    console: console === "1",
    peer: peerPolicy(env),
  } as const;
};
