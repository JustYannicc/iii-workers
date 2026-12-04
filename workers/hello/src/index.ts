import { registerWorker } from "iii-sdk";

// The engine address comes from III_URL; with none set the SDK uses the local default.
const worker = registerWorker(undefined, {
  workerDescription:
    "Proves a worker can register with the engine and be called.",
  workerName: "signalbox-hello",
});

worker.registerFunction(
  "hello::greet",
  (input: { name: string }) => ({ message: `Hello, ${input.name}` }),
  {
    description: "Greets the given name. Used to check the engine end to end.",
    request_format: {
      properties: { name: { type: "string" } },
      required: ["name"],
      type: "object",
    },
    response_format: {
      properties: { message: { type: "string" } },
      required: ["message"],
      type: "object",
    },
  }
);

const stop = () => {
  // Leave the engine cleanly, then let the process end.
  void worker.shutdown().finally(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
