// What a source imports to sit behind the health layer, and nothing else: the pull it serves, the
// shapes it answers in, the failures it may answer with, and the kinds with their units.
// `health/contracts` is what a caller of the layer imports; `health/testing` is the layer's
// stand-in for a source's tests.
//
//   import { pullContract } from "health/backend";
//   export const pullLive = implement(pullContract("example"), ({ cursor }) => …);
import { pullContract } from "./contracts.ts";

/**
 * What every source serves, by name: the layer's contracts for the source `backend` (the provider,
 * the first part of each id). `pnpm check:worker` reads it to hold a source to them.
 */
export const backendContracts = (backend: string) => ({
  pull: pullContract(backend),
});

export {
  DailyRecord,
  Deletion,
  HealthRecord,
  Instant,
  Kind,
  KIND_IDS,
  KINDS,
  LocalDate,
  NotOffered,
  NotPossible,
  Offset,
  Origin,
  PULL_SUFFIX,
  PullInput,
  PullOutput,
  PullRefused,
  pullContract,
  SampleRecord,
  SleepRecord,
  Stage,
  StageSeconds,
  StageSpan,
  toCanonical,
  unitOf,
  Window,
  WorkoutRecord,
} from "./contracts.ts";
