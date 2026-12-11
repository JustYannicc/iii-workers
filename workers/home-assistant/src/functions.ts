// Every provider operation the worker serves, in one layer the worker and the tests share.
import { serve } from "iii-effect";

import { actLive, reachLive } from "./handlers/act.ts";
import { browseLive, searchLive } from "./handlers/media.ts";
import {
  actionsLive,
  areasLive,
  devicesLive,
  historyLive,
  imageLive,
  infoLive,
  statesLive,
} from "./handlers/read.ts";

export const functions = serve(
  infoLive,
  areasLive,
  devicesLive,
  statesLive,
  actionsLive,
  reachLive,
  actLive,
  historyLive,
  imageLive,
  searchLive,
  browseLive
);
