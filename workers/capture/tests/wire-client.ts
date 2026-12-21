// A plain HTTP/1.1 client on a socket, so a test sees an answer byte for byte: the status line,
// every header in the order it was sent and the body. Only the Date header's value changes from
// run to run; it is written as <date>.
import { once } from "node:events";
import { connect } from "node:net";
import type { Socket } from "node:net";

import { Predicate } from "effect";

const HEAD_END = "\r\n\r\n";
const DATE_LINE = /^Date: .*$/mu;
const LENGTH_LINE = /^content-length: *(?<length>\d+)$/imu;

/** An open connection that reads one answer at a time. */
export interface Connection {
  readonly socket: Socket;
  /** Write bytes of a request; nothing is added. */
  readonly send: (bytes: Uint8Array) => void;
  /** The next whole answer, its Date value written as <date>. */
  readonly answer: () => Promise<string>;
  readonly close: () => void;
}

/** The length of the first whole answer in `buffered`, if it holds one yet. */
const complete = (buffered: Buffer): number | undefined => {
  const end = buffered.indexOf(HEAD_END);
  if (end === -1) {
    return undefined;
  }
  const head = buffered.toString("latin1", 0, end);
  const length = Number(LENGTH_LINE.exec(head)?.groups?.length ?? "0");
  const total = end + HEAD_END.length + length;
  return buffered.length >= total ? total : undefined;
};

const shown = (bytes: Buffer) =>
  bytes.toString("latin1").replace(DATE_LINE, "Date: <date>");

export const open = async (at: number | string): Promise<Connection> => {
  const socket = Predicate.isNumber(at)
    ? connect(at, "127.0.0.1")
    : connect({ path: at });
  await once(socket, "connect");
  // Whole answers wait here until asked for. Chunks are joined once per arrival, only while an
  // answer is incomplete: joining each chunk onto one growing buffer would be quadratic.
  const ready: string[] = [];
  const arrived = new EventTarget();
  let chunks: Buffer[] = [];
  let size = 0;
  let needed = 0;
  let ended = false;
  const take = () => {
    let buffered = Buffer.concat(chunks, size);
    let total = complete(buffered);
    while (total !== undefined) {
      ready.push(shown(buffered.subarray(0, total)));
      buffered = buffered.subarray(total);
      total = complete(buffered);
    }
    chunks = [buffered];
    size = buffered.length;
    const end = buffered.indexOf(HEAD_END);
    needed =
      end === -1
        ? size + 1
        : end +
          HEAD_END.length +
          Number(
            LENGTH_LINE.exec(buffered.toString("latin1", 0, end))?.groups
              ?.length ?? "0"
          );
  };
  socket.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= needed) {
      take();
      arrived.dispatchEvent(new Event("more"));
    }
  });
  const finish = () => {
    ended = true;
    // What is left when the server closes is an answer without a length, such as Node's own 400.
    if (size > 0) {
      ready.push(shown(Buffer.concat(chunks, size)));
      chunks = [];
      size = 0;
    }
    arrived.dispatchEvent(new Event("more"));
  };
  socket.on("end", finish);
  // A write after the server answered early and closed is expected here; the answer is what counts.
  socket.on("error", finish);
  const answer = async (): Promise<string> => {
    const next = ready.shift();
    if (next !== undefined) {
      return next;
    }
    if (ended) {
      throw new Error("Connection closed before the next answer");
    }
    await once(arrived, "more");
    return await answer();
  };
  return {
    answer,
    close: () => {
      socket.destroy();
    },
    send: (bytes) => {
      if (!socket.destroyed) {
        socket.write(bytes);
      }
    },
    socket,
  };
};

/** A request's bytes: the request line, these header lines as given, and the body. */
export const request = (
  method: string,
  path: string,
  headers: readonly (readonly [string, string])[],
  body: Uint8Array = new Uint8Array()
): Buffer => {
  const lines = [
    `${method} ${path} HTTP/1.1`,
    "Host: 127.0.0.1",
    ...headers.map(([name, value]) => `${name}: ${value}`),
  ];
  return Buffer.concat([
    Buffer.from(`${lines.join("\r\n")}${HEAD_END}`, "latin1"),
    body,
  ]);
};

/** One request on a fresh connection, and its answer. */
export const exchange = async (
  port: number | string,
  bytes: Uint8Array
): Promise<string> => {
  const connection = await open(port);
  try {
    connection.send(bytes);
    return await connection.answer();
  } finally {
    connection.close();
  }
};

/** Each request on a fresh connection, one after another. */
export const exchangeEach = async (
  port: number,
  [first, ...rest]: readonly Uint8Array[]
): Promise<readonly string[]> =>
  first === undefined
    ? []
    : [await exchange(port, first), ...(await exchangeEach(port, rest))];
