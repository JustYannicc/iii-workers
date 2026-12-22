import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
// The worker's functions with a stand-in for connect and fixed settings: no engine, no connect,
// no Google.
import { Layer, Schema } from "effect";

import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

type Settings = typeof settings.schema.Type;

/** What a fresh engine stores, with a region, so a test sees that it is sent. */
const DEFAULTS: Settings = {
  ...Schema.decodeUnknownSync(settings.schema)({}),
  region: "fr",
};

export const maps = (
  answer: Answer | ((sent: Sent) => Answer),
  changed: Partial<Settings> = {}
) =>
  withConnect(
    functions.pipe(Layer.provide(settings.of({ ...DEFAULTS, ...changed }))),
    answer
  );
