// The SDK copies every function's input and output into the engine's traces, and checks this
// variable on each call. For this worker that would be a person's photos as their libraries
// describe them (file names, captions, places) kept in the trace store for as long as traces are.
// It is set here, unconditionally: no environment can turn the copying back on for this worker.
process.env.III_DISABLE_TRACE_PAYLOADS = "1";

/** Whether this process keeps function payloads out of traces. */
export const payloadsOffTraces = () =>
  process.env.III_DISABLE_TRACE_PAYLOADS === "1";
