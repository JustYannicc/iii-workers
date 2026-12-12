// The SDK copies every function's input and output into the engine's traces, and checks this
// variable on each call. For this worker that would be what the person is told, which may be private, kept in the trace store for as
// long as traces are. It is set here, unconditionally: no environment can turn the copying back
// on for this worker.
export const keepPayloadsOffTraces = () => {
  process.env.III_DISABLE_TRACE_PAYLOADS = "1";
};
keepPayloadsOffTraces();

/** Whether this process keeps function payloads out of traces. */
export const payloadsOffTraces = () =>
  process.env.III_DISABLE_TRACE_PAYLOADS === "1";
