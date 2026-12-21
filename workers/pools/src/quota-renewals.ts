import { randomUUID } from "node:crypto";
import type { MessagePort, Worker } from "node:worker_threads";

import { Effect, Queue, Schema } from "effect";
import { readRenewalHolds, renewalHolds } from "gateway/managed";
import type { QuotaInput, RenewalHolds } from "gateway/managed";

const request = Schema.Struct({
  renewals: Schema.String.check(Schema.isUUID(4)),
});
const isRequest = Schema.is(request);
const response = Schema.Struct({
  ...request.fields,
  holds: Schema.NullOr(renewalHolds),
});
const isReply = Schema.is(response);

// Do not let an answer that arrives after the deadline satisfy a later tick.
export const requestRenewals = (port: MessagePort) =>
  Effect.callback<RenewalHolds>((resume) => {
    const renewals = randomUUID();
    const deadline = performance.now() + 1000;
    const reply = (message: typeof response.Type | boolean) => {
      if (isReply(message) && message.renewals === renewals) {
        port.off("message", reply);
        resume(
          Effect.succeed(performance.now() < deadline ? message.holds : null)
        );
      }
    };
    port.on("message", reply);
    port.postMessage({ renewals });
    return Effect.sync(() => {
      port.off("message", reply);
    });
  }).pipe(
    Effect.timeout(1000),
    Effect.orElseSucceed(() => null)
  );

export const serveRenewals = (
  thread: Pick<Worker, "on" | "off" | "postMessage">,
  input: QuotaInput,
  fresh: () => boolean
) =>
  Effect.gen(function* answerSampler() {
    const requests = yield* Queue.dropping<string>(1);
    const receive = (message: typeof request.Type | string) => {
      if (isRequest(message)) {
        Queue.offerUnsafe(requests, message.renewals);
      }
    };
    const next = Effect.gen(function* respond() {
      const renewals = yield* Queue.take(requests);
      const holds = yield* readRenewalHolds(input, fresh);
      thread.postMessage({ renewals, holds: fresh() ? holds : null }, []);
    });
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => thread.on("message", receive)),
      () => Effect.forever(next),
      () =>
        Effect.sync(() => {
          thread.off("message", receive);
        })
    );
  });
