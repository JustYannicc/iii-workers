// A job's fire as the engine delivers it, for the tests of a worker that uses `schedule()`: a tick
// sent to the job's function as an activation of the job's own observer. A job runs that, and
// refuses a direct call (a run by hand, or a tick of a caller's making) unless it allows one. The
// test layer sets the observer from `metadata.__test_observer`; on an engine only the engine does.
import { call } from "iii-effect";

import type { RunInput, RunOutput, schedule } from "../../src/schedule.ts";

type Job = Pick<ReturnType<typeof schedule>, "spec">;

/** The options of a call that arrives as an activation of the job's own observer. */
export const fromCron = (job: Job) => ({
  metadata: { __test_observer: `${job.spec.id}@cron::on-tick` },
});

/**
 * Fires `job` once, as the cron worker would for `at` (now when left out): its tick, delivered to
 * the job's own observer. The job's answer: whether it ran, and why not.
 */
export const fire = (job: Job, at: Date = new Date()) => {
  const time = at.toISOString();
  const input: typeof RunInput.Type = {
    input: { actual_time: time, expression: "", scheduled_time: time },
  };
  return call(job.spec, input, fromCron(job));
};

export type Fired = typeof RunOutput.Type;
