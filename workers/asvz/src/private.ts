// The SDK copies every function's input and output into the engine's traces, and checks this
// variable on each call. For this worker that would be a member's enrolments, memberships and
// course registrations kept in the trace store for as long as traces are. It is set here,
// unconditionally: no environment can turn the copying back on for this worker.
process.env.III_DISABLE_TRACE_PAYLOADS = "1";
