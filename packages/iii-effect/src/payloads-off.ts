// What `iii-effect/private` turns on, read without turning it on: a module that only asks (the
// connection, a worker's test) imports this, never `private.ts`, whose import sets the switch.

/** Whether this process keeps function payloads out of traces, read as iii-sdk reads it. */
export const payloadsOffTraces = (): boolean => {
  const value = process.env.III_DISABLE_TRACE_PAYLOADS;
  return value === "1" || value?.toLowerCase() === "true";
};
