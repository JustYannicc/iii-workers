// Only the main thread in a disposable drill gets this host. The writer's
// threads start the packed file with execArgv: [] and need no peer fixture.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

import type { startPools } from "../../../../pools/src/start.ts";
import { linuxPeer } from "../../../../pools/tests/linux-peer.ts";
import { isInstalledEntry, withHost } from "./installed-writer.ts";

const socket = process.env.POOLS_SOCKET;
assert.ok(
  socket !== undefined && process.env.ACCEPTANCE_HOST_SOCKET === socket,
  "ACCEPTANCE_HOST_SOCKET must name the drill socket"
);
const [, file] = process.argv;
assert.ok(file !== undefined && isInstalledEntry(file));
const entry = pathToFileURL(file).href;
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
  load(url, context, next) {
    if (url !== entry) {
      return next(url, context);
    }
    return {
      format: "module",
      shortCircuit: true,
      source: withHost(readFileSync(file, "utf-8"), import.meta.url),
    };
  },
});

export const onHost =
  (start: typeof startPools): typeof startPools =>
  (env, _uid, _peer, build, _host, reportRefusal) => {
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
      host,
      reportRefusal
    );
  };
