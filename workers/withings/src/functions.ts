// Every function the worker serves, in one layer the worker and the tests share.
import { serve } from "iii-effect";

import * as heart from "./heart.ts";
import * as own from "./own.ts";
import * as person from "./person.ts";
import { pullLive } from "./pull.ts";
import * as refused from "./refused.ts";
import * as series from "./series.ts";

export const functions = serve(
  pullLive,
  ...Object.values(own),
  ...Object.values(series),
  ...Object.values(heart),
  ...Object.values(person),
  ...Object.values(refused)
);
