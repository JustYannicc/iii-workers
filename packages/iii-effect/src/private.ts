// `iii-effect/private`: a worker whose functions return a person's own content imports this first in
// its `src/index.ts`, so their input and output stay out of the engine's traces.
//
// iii-sdk copies every function's input and output onto its `execute` span unless
// `III_DISABLE_TRACE_PAYLOADS` is "1" or "true", and reads the variable on each invocation (its
// `wrapHandler`), not when it loads or connects. So the value is set here, unconditionally: an
// environment that says "0" or "" cannot turn the copying back on, and nothing the worker runs
// after this import is served with it on.
//
// The SDK's helpers also patch `fetch` and record each request's `url.full` and `url.query` on a
// span, unredacted, a key in the query included. `layer()` turns that patch off in a process with
// payloads off (`connection.ts`), so the same import keeps those out too, and redacts the value of
// every query parameter on Effect's own client span and in its HTTP errors (`query-redaction.ts`):
// a person's search in a `q` stays out as well as a key.
process.env.III_DISABLE_TRACE_PAYLOADS = "1";

export { payloadsOffTraces } from "./payloads-off.ts";
