// A stand-in for the SDK client that behaves like it where this package relies on it: each
// invocation runs in its own AsyncLocalStorage context and OpenTelemetry span, and a call names
// the invocation it was made from as its caller.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

import { context, trace, TraceFlags } from "@opentelemetry/api";
import { constVoid } from "effect/Function";
import { InvocationError } from "iii-sdk";

import { isRecord } from "../src/is-record.ts";
import type { SdkClient } from "../src/sdk-client.ts";
import { memoryState } from "../src/state.ts";

const settled = async () => {
  await Promise.resolve();
};

/** An observer that is active from the start and stays so, unless `given` says otherwise. */
export const activeObserver = (
  given: Partial<ReturnType<SdkClient["observe"]>> = {}
): ReturnType<SdkClient["observe"]> => ({
  dispose: settled,
  onStateChange: () => constVoid,
  ready: settled,
  state: "active",
  ...given,
});

type Handler = (payload: unknown) => Promise<unknown>;

interface Current {
  function_id: string;
  invocation_id: string;
  caller?: {
    function_id?: string;
    invocation_id?: string;
    worker_id?: string;
    worker_name?: string;
  };
}

export interface SeenCall {
  readonly functionId: string;
  readonly invocationId: string;
  /** The invocation the call was made from, as the SDK saw it. */
  readonly callerInvocation: string | undefined;
  readonly traceId: string;
  readonly payload: unknown;
}

export const fakeSdk = (
  options: {
    readonly builtins?: Record<
      string,
      (payload: Record<string, unknown>) => unknown
    >;
    readonly fatal?: () => Error | undefined;
    /** The connection state the SDK reports; `connected` when absent. */
    readonly connection?: () => string;
    /** Who makes the calls sent from outside any invocation, as the engine stamps it. */
    readonly outside?: Current["caller"];
    /** When an observer becomes active; at once when absent. */
    readonly observerReady?: () => Promise<void>;
  } = {}
) => {
  const state = memoryState();
  const storage = new AsyncLocalStorage<Current>();
  const handlers = new Map<string, Handler>();
  const registrations = new Map<string, unknown>();
  const seen: SeenCall[] = [];
  const observed: unknown[] = [];
  let next = 0;
  const client: SdkClient = {
    isObserved: () => false,
    observers: () => [],
    onObserverAdded: constVoid,
    async call({ function_id, payload }) {
      const builtin = options.builtins?.[function_id];
      if (builtin !== undefined) {
        return builtin(isRecord(payload) ? payload : {});
      }
      const stored = state(function_id, payload);
      if (stored !== undefined) {
        return stored.value;
      }
      const handler = handlers.get(function_id);
      if (handler === undefined) {
        throw new InvocationError({
          code: "function_not_found",
          function_id,
          message: "Function not found",
        });
      }
      const caller = storage.getStore();
      next += 1;
      const invocation: Current = {
        function_id,
        invocation_id: `inv-${next}`,
        ...(caller === undefined
          ? options.outside && { caller: options.outside }
          : {
              caller: {
                function_id: caller.function_id,
                invocation_id: caller.invocation_id,
                worker_name: "fake",
              },
            }),
      };
      // Continue the caller's trace, as the engine does with the traceparent it is sent.
      const traceId =
        trace.getActiveSpan()?.spanContext().traceId ??
        randomBytes(16).toString("hex");
      const span = trace.wrapSpanContext({
        spanId: randomBytes(8).toString("hex"),
        traceFlags: TraceFlags.SAMPLED,
        traceId,
      });
      seen.push({
        callerInvocation: caller?.invocation_id,
        functionId: function_id,
        invocationId: invocation.invocation_id,
        payload,
        traceId,
      });
      try {
        return await context.with(
          trace.setSpan(context.active(), span),
          async () =>
            await storage.run(invocation, async () => await handler(payload))
        );
      } catch (error) {
        throw new InvocationError({
          code: "invocation_failed",
          function_id,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
    currentInvocation: () => storage.getStore(),
    getConnectionState: () => options.connection?.() ?? "connected",
    getFatalError: () => options.fatal?.(),
    observe(source, target, observerOptions) {
      observed.push({
        source,
        target,
        ...(observerOptions !== undefined &&
        Object.keys(observerOptions).length > 0
          ? { options: observerOptions }
          : {}),
      });
      return activeObserver(
        options.observerReady === undefined
          ? {}
          : { ready: options.observerReady }
      );
    },
    registerFunction(id, handler, registration) {
      handlers.set(id, handler);
      registrations.set(id, registration);
      return {
        unregister: () => {
          handlers.delete(id);
        },
      };
    },
    shutdown: settled,
  };
  return { client, handlers, observed, registrations, seen };
};
