// A worker over the stand-in SDK whose calls cross as JSON, as they do through the engine: the
// payload and the result are serialised and parsed again, and a handler's failure reaches the
// caller only as the SDK's `InvocationError` (code and message). For the across-call tests.
import { Duration, Layer, Stream } from "effect";
import type { WideEvent } from "evlog";
import { initLoggerLayer, loggerLayer } from "evlog/effect";

import { fromClient } from "../src/sdk-client.ts";
import type { SdkClient } from "../src/sdk-client.ts";
import { IIIWorker } from "../src/service.ts";
import { fakeSdk } from "./fake-sdk.ts";

/** What JSON makes of a value: `undefined` stays `undefined`, as a missing result. */
export const overJson = (value: unknown): unknown =>
  // oxlint-disable-next-line unicorn/prefer-structured-clone -- JSON is the point: a Date, a BigInt or a class does not survive it
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));

export interface WireWorker {
  readonly layer: Layer.Layer<IIIWorker>;
  /** Every payload and result as it crossed, in order. */
  readonly sent: unknown[];
  readonly events: WideEvent[];
  readonly sdk: ReturnType<typeof fakeSdk>;
}

/** A worker whose calls go through the stand-in SDK as JSON; its wide events land in `events`. */
export const wireWorker = (
  options: { readonly shutdownGrace?: Duration.Input } = {}
): WireWorker => {
  const sdk = fakeSdk();
  const sent: unknown[] = [];
  const events: WideEvent[] = [];
  const client: SdkClient = {
    ...sdk.client,
    call: async (request) => {
      const payload = overJson(request.payload);
      sent.push(payload);
      const result = overJson(await sdk.client.call({ ...request, payload }));
      sent.push(result);
      return result;
    },
  };
  const worker = fromClient(client, {
    name: "test-worker",
    reconnects: Stream.never,
    shutdownGrace: Duration.fromInputUnsafe(options.shutdownGrace ?? 0),
  });
  const layer = Layer.mergeAll(
    initLoggerLayer({
      drain: ({ event }) => {
        events.push(event);
      },
      silent: true,
    }),
    loggerLayer()
  ).pipe(Layer.provideMerge(Layer.succeed(IIIWorker, worker)));
  return { events, layer, sdk, sent };
};
