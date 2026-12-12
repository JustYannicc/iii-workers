// The SDK copies every function's input and output into the engine's traces, and checks this
// variable on each call. For this worker that would be a person's flashcards, review history and
// media, kept in the trace store for as long as traces are. It is set here, before anything is
// served, whatever the environment said: no environment turns it back on for this worker.
process.env.III_DISABLE_TRACE_PAYLOADS = "1";
