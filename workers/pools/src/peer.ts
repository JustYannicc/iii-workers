import pathsNode from "node:path";

import type { AcceptPeer } from "gateway/managed";

const invalid = () => new Error("Invalid pools peer configuration");
const id = (value: string | undefined) => {
  if (
    value === undefined ||
    !/^(?:0|[1-9][0-9]{0,9})$/u.test(value) ||
    Number(value) >= 0xff_ff_ff_ff
  ) {
    throw invalid();
  }
  return Number(value);
};

export const peerOptions = (
  env: NodeJS.ProcessEnv,
  localUid: number | undefined
) => {
  const path = env.POOLS_SOCKET;
  const expectUid = id(env.POOLS_PEER_UID);
  const expectGid = id(env.POOLS_PEER_GID);
  if (
    path === undefined ||
    path === "" ||
    !pathsNode.isAbsolute(path) ||
    path.includes("\0") ||
    localUid === undefined ||
    !Number.isInteger(localUid) ||
    localUid < 0 ||
    localUid >= 0xff_ff_ff_ff ||
    localUid === expectUid
  ) {
    throw invalid();
  }
  return { path, localUid, expectUid, expectGid };
};

export const refusePeer: AcceptPeer = async () => await Promise.resolve(false);
