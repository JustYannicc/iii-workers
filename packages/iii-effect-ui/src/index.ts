// Interfaces for iii workers in Effect: a page in iii's console calls its worker's functions with
// the worker's own contracts, and keeps its state, data and calls in Effect atoms.
export {
  connected,
  connectionState,
  ConnectionStates,
  ConsoleNotConnected,
  requireConnected,
} from "./connection.ts";
export type { ConnectionState } from "./connection.ts";
export { consoleWorker } from "./console.ts";
export { PageInputError } from "./input-words.ts";
export { events } from "./events.ts";
export {
  action,
  callNow,
  changes,
  consoleClient,
  consoleRuntime,
  live,
  query,
  tabReturn,
} from "./page.ts";
export type {
  LiveOptions,
  PaceOptions,
  QueryOptions,
  Source,
  LastAnswerOptions,
} from "./page.ts";
export { clearings, noAnswer, standingOf, visit } from "./remembered.ts";
export type { Standing, Visit } from "./remembered.ts";
export { failureOf } from "./result.ts";
