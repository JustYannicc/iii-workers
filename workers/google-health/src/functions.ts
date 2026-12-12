// Every function the worker serves, in one layer the worker and its tests share.
import { serve } from "iii-effect";

import { extrasLive } from "./extras.ts";
import { logsLive } from "./logs.ts";
import { pullLive } from "./pull.ts";
import {
  identityLive,
  listDevicesLive,
  listOriginsLive,
  listPointsLive,
  reconcilePointsLive,
  rollUpLive,
} from "./reads.ts";
import { describeSendsLive, refusalsLive } from "./refusals.ts";

export const functions = serve(
  pullLive,
  identityLive,
  listDevicesLive,
  listPointsLive,
  reconcilePointsLive,
  rollUpLive,
  listOriginsLive,
  ...extrasLive,
  ...logsLive,
  ...refusalsLive,
  ...describeSendsLive
);
