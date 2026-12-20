import { reporting } from "container-job/jobs";
import type { ProgressState } from "container-job/jobs";
import { Context } from "effect";

export class Progress extends Context.Service<Progress, ProgressState>()(
  "media/Progress"
) {}
export const { stage, step } = reporting(Progress);
