import "iii-effect/private";
import { runMain } from "iii-effect";

import { startPools } from "./start.ts";

runMain(startPools(process.env, process.geteuid?.()));
