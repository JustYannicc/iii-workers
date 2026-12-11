// The SDK copies every function's input and output into the engine's traces, and checks this
// variable on each call. For this worker they are a person's health records: sleep, heart,
// weight. It is set unconditionally: no environment can turn the copying back on.
process.env.III_DISABLE_TRACE_PAYLOADS = "1";
