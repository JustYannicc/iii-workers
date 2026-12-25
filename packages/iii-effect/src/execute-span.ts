// What the SDK's own `execute <function>` span says when a call fails: the failure's name. The
// error a handler throws is how its failure reaches the caller (wire.ts), so its message holds
// every field: a note's path, an address, an input that was refused. The caller needs them; the
// trace does not. So the span is told the name, and the thrown error is left as it is.
import type { Exception, Span, SpanStatus } from "@opentelemetry/api";

import { payloadsOffTraces } from "./payloads-off.ts";

const WITHHELD = "[redacted]";

const names = new WeakMap<Error, string>();

/** Says what a span may call `error`, which wire.ts knows from the contract it encoded it with. */
export const named = (error: Error, name: string): Error => {
  names.set(error, name);
  return error;
};

/**
 * Makes `span` name a failure rather than quote it. The function it answers takes what the
 * handler threw, whose name is known; the span is told that name whatever error it is handed. An
 * error without a name is a defect, whose words stay only with payloads on.
 */
export const namingFailures = (span: Span): ((thrown: Error) => void) => {
  let said: string | undefined;
  const name = () => said ?? (payloadsOffTraces() ? WITHHELD : undefined);

  const setStatus = span.setStatus.bind(span);
  span.setStatus = (status: SpanStatus) => {
    const message = status.message === undefined ? undefined : name();
    setStatus(message === undefined ? status : { ...status, message });
    return span;
  };

  const recordException = span.recordException.bind(span);
  span.recordException = (exception: Exception, time) => {
    const message = name();
    recordException(
      message === undefined ? exception : { message, name: message },
      time
    );
  };

  return (thrown) => {
    said = names.get(thrown);
  };
};
