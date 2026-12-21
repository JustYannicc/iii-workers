// Only the main thread in a disposable drill gets this host. The sampler
// starts the same index.ts with execArgv: [] and needs no peer fixture.
import "iii-effect/private";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

import { startPools as start } from "../../../../pools/src/start.ts";
import { linuxPeer } from "../../../../pools/tests/linux-peer.ts";

const entry = new URL("../../../../pools/src/index.ts", import.meta.url);
const socket = process.env.POOLS_SOCKET;
assert.ok(
  socket !== undefined && process.env.ACCEPTANCE_HOST_SOCKET === socket,
  "ACCEPTANCE_HOST_SOCKET must name the drill socket"
);
assert.equal(process.argv[1], fileURLToPath(entry));
assert.match(socket, /^\/(?:private\/)?tmp\/pm-[\w-]+\/[\w-]+\/door\.sock$/u);
assert.match(process.env.III_URL ?? "", /^ws:\/\/127\.0\.0\.1:\d+$/u);
assert.equal(process.env.POOL_SECRETS_BACKEND, "proof-vault");
assert.equal(process.env.POOL_NAME, "proof-pool");
assert.equal(process.env.POOLS_PEER_UID, "10003");
assert.equal(process.env.POOLS_PEER_GID, "10004");
const directory = statSync(socket.slice(0, socket.lastIndexOf("/")));
assert.ok(directory.isDirectory() && directory.mode % 4096 === 0o700);
assert.equal(directory.uid, process.geteuid?.());

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === entry.href && specifier === "./start.ts") {
      return { url: import.meta.url, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

export const startPools: typeof start = (env, _uid, _peer, build) => {
  const host = linuxPeer(10_002, 10_004);
  return start(
    env,
    host.uid,
    {
      require: () => {
        // The test socket has no kernel peer helper.
      },
      verify: async () => await Promise.resolve(true),
    },
    build,
    host
  );
};
