// A guard on its own socket or a listener passed by a service manager, or the tools' forwarder.
// The worker waits for the ready file outside the folder it copies into each container.
import { lstatSync, unlinkSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { parseArgs } from "node:util";

import { forwarder } from "./forward.ts";
import {
  guardProxy,
  keepServing,
  MOST_CONNECTIONS,
  PROXY_PORT,
} from "./proxy.ts";

const fail = (why: string, code: number): never => {
  process.stderr.write(`serve.ts: ${why}\n`);
  process.exit(code);
};

const options = () => {
  try {
    return parseArgs({
      options: {
        "allow-private": { type: "boolean" },
        connections: { type: "string" },
        forward: { type: "string" },
        ready: { type: "string" },
        socket: { type: "string" },
        "socket-fd": { type: "string" },
      },
      tokens: true,
    });
  } catch {
    return fail("Invalid guard arguments.", 2);
  }
};

const { values, tokens } = options();
const { forward, ready, socket, "socket-fd": fd } = values;
const listeners = tokens.filter(
  (token) =>
    token.kind === "option" &&
    ["socket", "socket-fd", "forward"].includes(token.name)
);
if (listeners.length !== 1 || socket === "" || forward === "") {
  fail(
    "Give exactly one of --socket <path>, --socket-fd 3 or --forward <path>.",
    2
  );
}
if ((ready === undefined && fd === undefined) || ready === "") {
  fail("--ready <file> is required with --socket or --forward.", 2);
}
if (fd !== undefined) {
  if (fd !== "3") {
    fail(
      "--socket-fd must be 3, the first descriptor passed by the service manager.",
      2
    );
  }
  const { LISTEN_FDS, LISTEN_PID } = process.env;
  if (LISTEN_FDS !== undefined && LISTEN_FDS !== "1") {
    fail("LISTEN_FDS must be 1 for a single guard socket.", 2);
  }
  if (LISTEN_PID !== undefined && LISTEN_PID !== String(process.pid)) {
    fail("LISTEN_PID must name this guard process.", 2);
  }
  if (values["allow-private"] === true) {
    fail("--socket-fd cannot be used with --allow-private.", 2);
  }
}

const connections = Number(values.connections ?? MOST_CONNECTIONS);
if (!Number.isSafeInteger(connections) || connections < 1) {
  fail("--connections must be a positive integer.", 2);
}

// A listen error can contain the address. Never copy it or a request to the program's output.
const notListening = () => fail("The guard or forwarder could not listen.", 1);
const listening = (server: Server, start: (done: () => void) => void) => {
  server.once("error", notListening);
  start(() => {
    server.off("error", notListening);
    if (ready !== undefined) {
      try {
        writeFileSync(ready, "");
      } catch {
        fail("Could not write the ready file.", 1);
      }
    }
    keepServing(process, (line) => {
      process.stderr.write(line);
    });
  });
};

try {
  if (forward === undefined) {
    const server = guardProxy({
      allowPrivate: values["allow-private"] === true,
      connections,
    });
    if (socket === undefined) {
      listening(server, (done) => {
        server.listen({ fd: 3 }, done);
      });
    } else {
      // A stopped guard can leave its socket behind. Never remove a different kind of file.
      if (lstatSync(socket, { throwIfNoEntry: false })?.isSocket() === true) {
        unlinkSync(socket);
      }
      listening(server, (done) => {
        server.listen({ path: socket }, done);
      });
    }
  } else {
    const server = forwarder(forward);
    listening(server, (done) => {
      server.listen(PROXY_PORT, "127.0.0.1", done);
    });
  }
} catch {
  notListening();
}
