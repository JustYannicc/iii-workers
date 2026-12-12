// What the worker offers, for callers to import as `withings/contracts`: the health layer's pull,
// Withings' own reads, the one change Withings lets an app make, and what it does not give.
// Every function but the pull takes `account`, the name of a connected Withings account; without
// it the default account is used. The pull answers for each connected account in turn.
import { pullContract } from "health/backend";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { getHeart, HeartRecording, listHeart } from "./contracts/heart.ts";
export { confirmMeasures, getGoals } from "./contracts/person.ts";
export {
  ActivityDay,
  Device,
  intraday,
  listActivity,
  listDevices,
  listMeasures,
  listSleep,
  listWorkouts,
  MeasureGroup,
  Night,
  sleepSeries,
  WorkoutOut,
} from "./contracts/reads.ts";
export {
  addMeasure,
  coaching,
  describeShare,
  exportData,
  healthScore,
  programs,
  readiness,
  scores,
  setGoals,
  setReminders,
  share,
  sleepScore,
  watchChanges,
  workoutRoute,
} from "./contracts/refused.ts";
export {
  Failure,
  RangeRefused,
  RATE_LIMITED,
  SignInNotOffered,
  WithingsRefused,
} from "./contracts/shared.ts";

/** The health layer's pull: records changed since a cursor, in the layer's shapes. */
export const pull = pullContract("withings");
