import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
// The worker's functions with a stand-in for connect and fixed settings: no engine, no connect,
// no Google.
import { Layer } from "effect";

import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

const DEFAULTS = {
  language: "en",
  region: "fr",
  units: "METRIC",
} as const;

export const maps = (
  answer: Answer | ((sent: Sent) => Answer),
  current: typeof settings.schema.Type = DEFAULTS
) => withConnect(functions.pipe(Layer.provide(settings.of(current))), answer);
