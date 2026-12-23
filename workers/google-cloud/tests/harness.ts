import { Layer } from "effect";

import { Looks } from "../src/apis.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

export const served = functions.pipe(
  Layer.provide(Looks.layer),
  Layer.provide(settings.of({ checkEveryMinutes: 60, pageSize: 25 }))
);
