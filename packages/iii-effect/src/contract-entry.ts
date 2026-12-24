// `iii-effect/contract`: what a contract needs and nothing that needs Node, so a console page, a
// view or an app can import its worker's own contracts and call its functions with them. Every
// export here is also on `iii-effect`; a worker's `src/contracts.ts` imports from here.
export { defineFunction, Facts } from "./contract.ts";
export {
  ConnectionDeclaration,
  Connections,
  connectionsContract,
  Need,
} from "./connections-contract.ts";
export { LimitReading, limitsContract } from "./limits-contract.ts";
export type {
  AnySpec,
  CallerBound,
  Callers,
  FunctionSpec,
  GuardDeclaration,
  GuardFacts,
  OnBehalf,
  JsonCodec,
  WireSchema,
} from "./contract.ts";
export { CallFailed, ObserveFailed } from "./failures.ts";
export { publicInRedactedFailure } from "./failure-redaction.ts";
