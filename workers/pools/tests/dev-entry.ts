// Isolated test hosts only. This entry accepts every process that can reach the socket.
import "iii-effect/private";
import { runMain } from "iii-effect";

import { peerOptions } from "../src/peer.ts";
import { poolsWorker } from "../src/worker.ts";

runMain(
  poolsWorker(
    async () => await Promise.resolve(true),
    peerOptions(process.env, process.geteuid?.())
  )
);
