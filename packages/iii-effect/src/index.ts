// Write iii workers in Effect, with one evlog wide event per function invocation.
import "./worker-places.ts";

export { defineFunction, Facts, observerAsks } from "./contract.ts";
export type {
  CallerBound,
  Callers,
  FunctionSpec,
  GuardDeclaration,
  GuardFacts,
  OnBehalf,
  WireSchema,
} from "./contract.ts";
export {
  Answer,
  decide,
  functionMatches,
  guard,
  GuardVerdict,
  RulesNotReady,
} from "./guard.ts";
export type { GuardDecision, GuardOptions } from "./guard.ts";
export { implement, serve } from "./serve.ts";
export type { Implementation } from "./serve.ts";
export {
  call,
  withoutCallsAgain,
  enqueue,
  isObserved,
  neverLanded,
  ranUnwritten,
  observe,
  observerArgs,
  observerFilters,
  raise,
  reconnects,
  refuseObservers,
} from "./call.ts";
export type { CallOptions, RaiseOptions } from "./call.ts";
export { layer } from "./connection.ts";
export type { WorkerOptions } from "./connection.ts";
export { runMain } from "./main.ts";
export { eventText, testLayer } from "./test-layer.ts";
export { waitFor } from "./wait-for.ts";
export type { WaitForOptions } from "./wait-for.ts";
export type { MemoryState, TestLayerOptions } from "./test-layer.ts";
export { memoryState } from "./state.ts";
export type {
  IIIWorker,
  Invocation,
  ObserveOptions,
  ObserverFilter,
  ObserverRefusal,
  ObserveSource,
} from "./service.ts";
// The invocation a handler runs in, with the worker that called it (as the engine names it).
export { CurrentInvocation } from "./service.ts";
export {
  appCaller,
  callerConnection,
  callerIs,
  callerName,
  CallerWait,
  knownCaller,
  settledCaller,
} from "./caller.ts";
export type { Caller, Recognition } from "./caller-directory.ts";
export { CONSOLE_PREFIX, ownNamespace } from "./caller-directory.ts";
/** Whether this runtime failed the key self-test, so a payload whose object key cannot be read reliably here is refused. */
export {
  forceKeyGuard,
  keysGuarded,
  unreadableKeyIn,
} from "./backslash-keys.ts";
export type { KeyGuard } from "./backslash-keys.ts";
export { functionFacts, setFunctionFact } from "./function-facts.ts";
export {
  failureKind,
  failureName,
  failureText,
  saidOnce,
  sayingChanges,
  sayOnChange,
} from "./said-once.ts";
export type { Saying } from "./said-once.ts";
export { CallFailed, ObserveFailed } from "./failures.ts";
export { publicInRedactedFailure } from "./failure-redaction.ts";
export { EvlogLogger } from "evlog/effect";
export { asUnit } from "./wide-event.ts";
export { defineSession } from "./session.ts";
export type { Session } from "./session.ts";
export { defineSettings, SecretRef } from "./settings.ts";
export { entryId as settingsEntryId } from "./settings-entry.ts";
export type { Settings } from "./settings.ts";
export { NoSuchView, viewFiles, viewReader, ViewResource } from "./view.ts";
export { consolePage, uiContent, UiAssetMissing } from "./console-page.ts";
export { configChangeId, connectionsId, uiContentId } from "./ids.ts";
export {
  ConnectionDeclaration,
  Connections,
  Need,
  connectionsContract,
} from "./connections-contract.ts";
export { servedConnections } from "./connections.ts";
export {
  VIEW_MIME,
  ViewMeta,
  viewReaderId,
  viewUri,
  VISIBILITIES,
} from "./view-spec.ts";
export type {
  ViewCsp,
  ViewDeclaration,
  ViewOptions,
  ViewPermissions,
  Visibility,
} from "./view-spec.ts";
