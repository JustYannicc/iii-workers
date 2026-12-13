// The worker for the proof on an engine: everything src/index.ts runs, with the writes as they
// will be served once their routes are confirmed (tests/unconfirmed.ts) in place of their
// refusals, so the proof reaches the code that will spend. The shipped worker refuses those writes
// (tests/refusals.test.ts proves it).
//
//   MIGROS_WEB_URL=http://127.0.0.1:4720 node --import ../../scripts/engine-check.ts \
//     --env-file=../../.env live/worker.ts
import "iii-effect/private";
import { runWorker } from "../src/worker.ts";
import { onceConfirmed } from "../tests/unconfirmed.ts";

runWorker(onceConfirmed);
