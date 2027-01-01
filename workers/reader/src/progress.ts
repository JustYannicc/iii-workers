import { reporting } from "container-job/jobs";
import type { ProgressState } from "container-job/jobs";
import { Context, Effect } from "effect";

import type { Kind } from "./contracts.ts";

export interface ReadingProgress extends ProgressState {
  readonly readId: string;
  kind: Kind | null;
}

export class Progress extends Context.Service<Progress, ReadingProgress>()(
  "reader/Progress"
) {}
export const { stage, step } = reporting(Progress);

export const setKind = (kind: Kind) =>
  Effect.gen(function* setProgressKind() {
    const progress = yield* Progress;
    progress.kind = kind;
  });
