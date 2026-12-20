import "iii-effect/private";
import { runMain } from "iii-effect";

import { peerOptions, refusePeer } from "./peer.ts";
import { poolsWorker } from "./worker.ts";

const options = peerOptions(process.env, process.getuid?.());
// Peer support belongs here. Require platform support before handing
// the worker a verifier bound to these startup options.
runMain(poolsWorker(refusePeer, options));
