// For the combined fixture's private socket only. This entry exercises the
// real worker on a synthetic host and cannot prove Linux peer credentials.
import "iii-effect/private";
import { Layer } from "effect";
import { runMain } from "iii-effect";

import { startPools } from "../src/start.ts";
import { worker } from "../src/worker.ts";
import { linuxPeer } from "./linux-peer.ts";

const host = linuxPeer(10_002, 10_004);
runMain(
  startPools(
    process.env,
    host.uid,
    {
      require: () => {
        // Synthetic host, no kernel helper.
      },
      verify: async () => await Promise.resolve(true),
    },
    undefined,
    host
  ).pipe(Layer.provide(worker))
);
