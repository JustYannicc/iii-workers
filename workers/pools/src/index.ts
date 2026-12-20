import "iii-effect/private";
import { runMain } from "iii-effect";
import { requirePeerSupport, verifyPeer } from "unix-peer";

import { startPools } from "./start.ts";

// The peer check compares the effective uid, so the worker passes its own.
runMain(
  startPools(process.env, process.geteuid?.(), {
    require: requirePeerSupport,
    verify: verifyPeer,
  })
);
