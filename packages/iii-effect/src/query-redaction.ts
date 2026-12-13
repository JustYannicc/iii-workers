// A worker with payloads off keeps the values of every URL query parameter off its spans and out of
// its HTTP errors. Effect's HTTP client records each request's `url.full` and `url.query` on its
// span, redacting only the values of parameters whose names are in `UrlParams.CurrentRedactedNames`
// (by default a few signature names) or that were given as a `Redacted`. A person's search (a Gmail
// `q`, a calendar or Drive query) is a plain parameter, so in a process with payloads off every
// name is redacted: the span keeps `q=REDACTED`, the parameter names and the path.
import { Effect, Layer } from "effect";
import { UrlParams } from "effect/http";

import { payloadsOffTraces } from "./payloads-off.ts";

/** Matches every parameter name, the empty one included. */
const EVERY_NAME = /^/u;

/** Every query parameter's value redacted on client spans and in HTTP errors. */
export const everyQueryValueRedacted: Layer.Layer<never> = Layer.succeed(
  UrlParams.CurrentRedactedNames,
  [EVERY_NAME]
);

/** `everyQueryValueRedacted` when this process keeps payloads out of traces, read as it builds. */
export const queryRedaction: Layer.Layer<never> = Layer.unwrap(
  Effect.sync(() =>
    payloadsOffTraces() ? everyQueryValueRedacted : Layer.empty
  )
);
