// Every function the worker serves, in one layer the worker and the tests share.
import { serve } from "iii-effect";

import * as own from "./own.ts";
import { pullLive } from "./pull.ts";
import * as series from "./series.ts";

export const functions = serve(
  pullLive,
  ...Object.values(own),
  ...Object.values(series)
);
