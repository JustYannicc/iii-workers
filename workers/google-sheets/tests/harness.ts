// Every function on a test worker, on fixed settings, for withConnect to stand connect beside.
import { Layer } from "effect";

import { served } from "../src/served.ts";
import { settings } from "../src/settings.ts";

export const functions = (maxCells = 10_000) =>
  served.pipe(Layer.provide(settings.of({ maxCells })));

export const ID = "1abcDEF_ghi-JKLmno";
