// The durable workflows the worker runs, on iii-effect-workflow: scheduled sends and snoozes.
import { Layer } from "effect";
import * as IIIWorkflow from "iii-effect-workflow";

import { scheduleJournal } from "./rows.ts";
import { ScheduledSendLive } from "./scheduled.ts";
import { SnoozeLive } from "./snooze.ts";

/** The workflow engine with every workflow of the worker, for the worker and its tests. */
export const workflowLayer = (options: IIIWorkflow.Options) =>
  Layer.mergeAll(ScheduledSendLive, SnoozeLive).pipe(
    Layer.provideMerge(IIIWorkflow.layer(options)),
    Layer.provideMerge(scheduleJournal)
  );
