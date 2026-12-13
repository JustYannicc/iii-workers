// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns a person's orders, addresses and receipts, so it
// keeps payloads out.
import "iii-effect/private";
import { functions } from "./functions.ts";
import { runWorker } from "./worker.ts";

runWorker(functions);
