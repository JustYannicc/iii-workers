// Asked in the tools' container after a tool fails: does the guard still answer through the
// forwarder? Any HTTP answer (a refusal included) means it does, and exit 0; no answer within three
// seconds, a reset or a closed connection mean it does not, and exit 1. It asks for `/`, which is
// no absolute address: the guard refuses it itself (400), looking up and connecting to nothing.
//   node probe.ts
import { connect } from "node:net";

import { PROXY_PORT } from "./proxy.ts";

const ANSWER_MS = 3000;

const socket = connect(PROXY_PORT, "127.0.0.1");
const end = (code: number) => {
  socket.destroy();
  process.exit(code);
};
socket.setTimeout(ANSWER_MS, () => {
  end(1);
});
socket.once("data", (chunk: Buffer) => {
  end(chunk.toString("latin1").startsWith("HTTP/") ? 0 : 1);
});
socket.once("error", () => {
  end(1);
});
socket.once("close", () => {
  end(1);
});
socket.write("GET / HTTP/1.0\r\n\r\n");
