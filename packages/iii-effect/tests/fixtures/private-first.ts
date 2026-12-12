// A worker's entry as AGENTS.md has it: `iii-effect/private` first, then everything else. The
// module after it prints the switch as it finds it when it loads, and again once all have loaded.
import { payloadsOffTraces } from "iii-effect/private";

import "./reads-trace-switch.ts";

console.log(
  JSON.stringify({
    afterLoad: process.env.III_DISABLE_TRACE_PAYLOADS,
    off: payloadsOffTraces(),
  })
);
