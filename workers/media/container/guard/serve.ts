// What the media container runs first: the guarded proxy (proxy.ts) on its loopback, and a file
// that says it listens, which the worker waits for before any tool runs. The file is outside the
// folder the worker copies in, so none can come in with it.
//   node serve.ts --ready <file> [--allow-private]
import { writeFileSync } from "node:fs";

import { guardProxy, keepServing, PROXY_PORT } from "./proxy.ts";

const ready = process.argv[process.argv.indexOf("--ready") + 1];
if (!process.argv.includes("--ready") || ready === undefined) {
  process.stderr.write("serve.ts: --ready <file> is required\n");
  process.exit(2);
}

const server = guardProxy({
  allowPrivate: process.argv.includes("--allow-private"),
});
// Until it listens, a failure (the port taken) ends it, and the worker, finding no ready file,
// starts no tool.
const notListening = (failure: Error) => {
  process.stderr.write(`serve.ts: ${String(failure)}\n`);
  process.exit(1);
};
server.once("error", notListening);
server.listen(PROXY_PORT, "127.0.0.1", () => {
  server.off("error", notListening);
  keepServing(process, (line) => {
    process.stderr.write(line);
  });
  writeFileSync(ready, "");
});
