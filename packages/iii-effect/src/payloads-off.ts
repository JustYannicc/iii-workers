// `iii-effect/payloads-off`: what `iii-effect/private` turns on, read without turning it on. A module
// that only asks (the connection, connect's kit before it asks for key material, a worker's test)
// imports this, never `private.ts`, whose import sets the switch. No Node needed: where there is no
// `process` (a page), payloads are not off.

/** Whether this process keeps function payloads out of traces, read as iii-sdk reads it. */
export const payloadsOffTraces = (): boolean => {
  const value =
    typeof process === "undefined"
      ? undefined
      : process.env.III_DISABLE_TRACE_PAYLOADS;
  return value === "1" || value?.toLowerCase() === "true";
};
