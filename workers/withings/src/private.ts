// The SDK copies every function's input and output into the engine's traces, and checks this
// variable on each call. For this worker that would be a person's weight, heart rate and nights. It is set unconditionally:
// no environment can turn the copying back on.
process.env.III_DISABLE_TRACE_PAYLOADS = "1";

/** Whether this process keeps function payloads out of traces. */
export const payloadsOffTraces = () =>
  process.env.III_DISABLE_TRACE_PAYLOADS === "1";
