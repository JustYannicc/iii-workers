// What the home holds says who is home, what is open and what is playing: none of it goes into
// the engine's traces. Imported first, so it is set before anything is served.
process.env.III_DISABLE_TRACE_PAYLOADS = "1";
