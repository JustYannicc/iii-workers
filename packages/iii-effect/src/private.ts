// `iii-effect/private`: a worker whose functions return a person's own content imports this first in
// its `src/index.ts`, so their input and output stay out of the engine's traces.
//
// iii-sdk copies every function's input and output onto its `execute` span unless
// `III_DISABLE_TRACE_PAYLOADS` is "1" or "true", and reads the variable on each invocation (its
// `wrapHandler`), not when it loads or connects. So the value is set here, unconditionally: an
// environment that says "0" or "" cannot turn the copying back on, and nothing the worker runs
// after this import is served with it on.
process.env.III_DISABLE_TRACE_PAYLOADS = "1";

/** Whether this process keeps function payloads out of traces, read as iii-sdk reads it. */
export const payloadsOffTraces = (): boolean => {
  const value = process.env.III_DISABLE_TRACE_PAYLOADS;
  return value === "1" || value?.toLowerCase() === "true";
};
