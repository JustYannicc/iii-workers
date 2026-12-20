import { validPeerOptions } from "unix-peer";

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
  localUid: number | undefined,
  host?: Parameters<typeof validPeerOptions>[1]
) => {
  const path = env.POOLS_SOCKET;
  const expectUid = id(env.POOLS_PEER_UID);
  const expectGid = id(env.POOLS_PEER_GID);
  if (path === undefined || localUid === undefined) {
    throw invalid();
  }
  const options = { path, localUid, expectUid, expectGid };
  if (!validPeerOptions(options, host)) {
    throw invalid();
  }
  return options;
};
