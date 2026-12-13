// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns a person's orders, addresses and receipts, so it
// keeps payloads out.
import "iii-effect/private";
// Request paths are ids only: its paths go to web-sessions, which takes no params yet, and hold only Migros' order, list and coupon ids.
import { functions } from "./functions.ts";
import { runWorker } from "./worker.ts";

runWorker(functions);
