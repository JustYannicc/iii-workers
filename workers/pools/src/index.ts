import "iii-effect/private";
import { Layer } from "effect";
import { runMain } from "iii-effect";

import { startPools } from "./start.ts";
import { worker } from "./worker.ts";

runMain(
  startPools(process.env, process.geteuid?.()).pipe(Layer.provide(worker))
);
