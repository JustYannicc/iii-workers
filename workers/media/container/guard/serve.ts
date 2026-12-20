// What each of a job's two containers runs first, and a file that says it listens, which the
// worker waits for before going on. The file is outside the folder the worker copies in, so none
// can come in with it.
//   node serve.ts --socket <path> --ready <file> [--allow-private]
//     in the guard's container: the guarded proxy (proxy.ts) on the Unix socket at <path>, in the
//     folder both containers share
//   node serve.ts --forward <path> --ready <file>
//     in the tools' container, which has no network: 127.0.0.1:3128 handed on to that socket
import { rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";

import { forwarder } from "./forward.ts";
import { guardProxy, keepServing, PROXY_PORT } from "./proxy.ts";

const valueOf = (name: string) => {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
};
const fail = (why: string, code: number) => {
  process.stderr.write(`serve.ts: ${why}\n`);
  process.exit(code);
};

const ready = valueOf("--ready");
const socket = valueOf("--socket");
const forward = valueOf("--forward");
if (ready === undefined || (socket === undefined) === (forward === undefined)) {
  fail(
    "--ready <file>, and one of --socket <path> or --forward <path>, are required",
    2
  );
}

// Until it listens, a failure (the port or the socket taken) ends it, and the worker, finding no
// ready file, goes no further. After that, an error no handler took is written down.
const notListening = (failure: Error) => {
  fail(String(failure), 1);
};

const listening = (server: Server, start: (done: () => void) => void) => {
  server.once("error", notListening);
  start(() => {
    server.off("error", notListening);
    keepServing(process, (line) => {
      process.stderr.write(line);
    });
    writeFileSync(ready ?? "", "");
  });
};

if (socket === undefined) {
  const server = forwarder(forward ?? "");
  listening(server, (done) => {
    server.listen(PROXY_PORT, "127.0.0.1", done);
  });
} else {
  const server = guardProxy({
    allowPrivate: process.argv.includes("--allow-private"),
  });
  rmSync(socket, { force: true });
  listening(server, (done) => {
    server.listen({ path: socket }, done);
  });
}
