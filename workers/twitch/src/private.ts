// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns what it reads from a person's account, so it keeps
// payloads out whatever its environment says: an environment that turns them on is overruled.
export const keepPayloadsOutOfTraces = () => {
  process.env.III_DISABLE_TRACE_PAYLOADS = "1";
};
