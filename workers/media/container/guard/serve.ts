// What the media container runs first: the guarded proxy (proxy.ts) on its loopback, and a file
// that says it listens, which the worker waits for before any tool runs.
//   node serve.ts [--allow-private]
import { writeFileSync } from "node:fs";
import path from "node:path";

import { guardProxy, PROXY_PORT } from "./proxy.ts";

const server = guardProxy({
  allowPrivate: process.argv.includes("--allow-private"),
});
server.listen(PROXY_PORT, "127.0.0.1", () => {
  writeFileSync(path.join(import.meta.dirname, "ready"), "");
});
