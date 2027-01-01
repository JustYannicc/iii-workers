// `iii-effect/client`: calling and observing functions by their contracts, and the IIIWorker they
// run on, with nothing that needs Node. A page provides its own IIIWorker (iii-effect-ui does, over
// iii's console) and calls its worker's functions exactly as another worker does.
export {
  call,
  neverLanded,
  observe,
  ranUnwritten,
  reconnects,
} from "./call.ts";
export type { CallOptions } from "./call.ts";
export { IIIWorker } from "./service.ts";
export type {
  Handler,
  IncomingCall,
  ObserveOptions,
  ObserveSource,
  Registration,
  Request,
} from "./service.ts";
export { configChangeId, uiContentId } from "./ids.ts";
export { isRecord } from "./is-record.ts";
// A repeating call's failure said once per change, as a worker says it: needs nothing of Node.
export { failureName, sayingChanges, sayOnChange } from "./said-once.ts";
export { ENVELOPE_KEY, ENVELOPE_START, FORMAT } from "./wire-call.ts";
// The invocation a handler runs in: which function of the worker's it is.
export { CurrentInvocation } from "./service.ts";
