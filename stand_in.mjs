// Plays the router and one local speech provider. Answers are made up.
const url = process.argv[2];
const model = { id: "parakeet-demo", provider: "sherpa", display_name: "Parakeet demo", speech: { modality: "stt", streaming: true } };
const answers = {
  "router::provider::list": { providers: [{ id: "sherpa", display_name: "Sherpa", configured: true, available: true, locality: "local" }] },
  "router::models::list": { models: [model] },
  "router::voices::list": { voices: [] },
  "router::transcribe": { provider: "sherpa", model: "parakeet-demo", text: "made up words" },
  "router::transcribe_live": {},
  "provider::sherpa::transcribe": {}, "provider::sherpa::transcribe_live": {}, "provider::sherpa::speak": {},
  "dictionary::list": { entries: [] },
};
const socket = new WebSocket(url);
const send = (message) => socket.send(JSON.stringify(message));
socket.addEventListener("message", ({ data }) => {
  const msg = JSON.parse(data);
  if (msg.type === "workerregistered") {
    send({ type: "invokefunction", function_id: "engine::workers::register", invocation_id: crypto.randomUUID(), namespace: "default",
      data: { runtime: "node", name: "dictionary", namespace: "default", pid: process.pid } });
  } else if (msg.type === "invocationresult") {
    if (msg.error) { console.error(JSON.stringify(msg.error)); process.exit(1); }
    for (const id of Object.keys(answers)) send({ type: "registerfunction", id, request_format: null, response_format: null });
    console.log("ready");
  } else if (msg.type === "invokefunction" && msg.invocation_id) {
    send({ type: "invocationresult", function_id: msg.function_id, invocation_id: msg.invocation_id, result: answers[msg.function_id] ?? null });
  }
});
socket.addEventListener("close", () => process.exit(0));
