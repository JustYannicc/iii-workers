// What the gateway's managed runtime takes from Watch to coordinate grants with routing: the
// store's migration, the exclusion feed, recovery after a takeover, the drain, and the
// operator's slot-and-phase view. It holds no provider integration: no redemption runs, so an
// attempt never passes `prepared`.
//
// Startup order: `migrateGrantStore`, then routing's `initialize` with this feed among its
// `grantExclusions`, then `recoverGrantAttempts` with the router's lease.
export { migrateGrantStore } from "./store.ts";
export type {
  GrantAttempt,
  GrantAttemptState,
  PrepareGrantAttempt,
} from "./store.ts";
export { GrantUnavailable } from "./fence.ts";
export type { GrantLease } from "./fence.ts";
export {
  grantPhases,
  observedGrantExclusions,
  grantQuestions,
  watchExclusions,
} from "./exclusions.ts";
export type { GrantPhase, Slot } from "./exclusions.ts";
export {
  DEFAULT_DRAIN_MS,
  MAX_DRAIN_MS,
  beginGrantDrain,
  drainGrantAttempt,
  stepGrantDrain,
  sweepGrantDrains,
} from "./drain.ts";
export type {
  DrainBegun,
  DrainResult,
  GrantDrain,
  LiveHolds,
} from "./drain.ts";
export { abandonGrantAttempt, recoverGrantAttempts } from "./transitions.ts";
export type { Recovered } from "./transitions.ts";
