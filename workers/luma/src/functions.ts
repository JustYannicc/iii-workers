// Every function the worker serves, in one layer the worker and the tests share. They need the
// settings, and the key-value store the watcher keeps its records in.
import { Layer } from "effect";
import { serve } from "iii-effect";

import { calendarEventsLive } from "./feeds.ts";
import { addGuestsLive, cancelEventLive } from "./host.ts";
import * as routes from "./routes.ts";
import {
  addWatchLive,
  checkLive,
  listWatchesLive,
  onChangeLive,
  removeWatchLive,
  tick,
} from "./watch.ts";

/** Every handler but luma::on-change's own, which tests replace to see what is raised. */
export const handlers = [
  cancelEventLive,
  addGuestsLive,
  calendarEventsLive,
  ...Object.values(routes),
  addWatchLive,
  removeWatchLive,
  listWatchesLive,
  checkLive,
] as const;

export const functions = Layer.mergeAll(
  serve(...handlers, onChangeLive),
  tick.layer
);
