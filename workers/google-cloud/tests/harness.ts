import { Layer } from "effect";

import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

export const served = functions.pipe(
  Layer.provide(settings.of({ pageSize: 25 }))
);
