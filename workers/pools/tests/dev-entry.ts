// Isolated test hosts only. This entry accepts every process that can reach the socket.
import "iii-effect/private";
import { runMain } from "iii-effect";

import { startPools } from "../src/start.ts";

runMain(
  startPools(process.env, process.geteuid?.(), {
    require: () => {
      /* No peer helper on the isolated test host. */
    },
    verify: async () => await Promise.resolve(true),
  })
);
