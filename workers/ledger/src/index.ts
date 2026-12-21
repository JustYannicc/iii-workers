import "iii-effect/private";
import { layer, runMain } from "iii-effect";

import { ledger } from "./worker.ts";

runMain(ledger(layer, process.env.LEDGER_MAINTENANCE === "enabled"));
