// Removes expired pictures whose keys this worker recorded in its own state.
import { Effect } from "effect";
import { schedule } from "iii-effect-adapters/schedule";

import { Failure } from "../contracts/errors.ts";
import { settings } from "../settings.ts";
import { sweepPictures } from "../storage.ts";

export const picturesSweep = schedule(
  {
    cron: "0 * * * * *",
    description: "Removes home pictures past their configured lifetime.",
    error: Failure,
    id: "smart-home::pictures::sweep",
  },
  () =>
    Effect.gen(function* sweep() {
      const { pictures } = yield* settings.get;
      yield* sweepPictures(pictures.minutes);
    })
);
