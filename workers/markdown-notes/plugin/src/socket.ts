// The socket the engine's SDK connects through. The build puts `WebSocket` from here where the SDK
// says `WebSocket` (build.ts, `inject`), so the choice is the plugin's and Obsidian's own global
// stays as it is.
//
// On a phone it is the web view's own. On a computer it is `ws`, over Node, which Obsidian's
// desktop app has: a page's WebSocket says which page opened it (`Origin: app://obsidian.md`), and
// an engine refuses pages on its worker port, since any site a person visits could otherwise
// connect as a worker. Its list of allowed origins takes only http and https addresses, so
// Obsidian cannot be on it. The plugin is a program the person installed, and connects as one,
// saying no origin, as every native SDK does. A page may also not open a plain `ws://` address
// anywhere but on its own machine; a program may.

/** How long an address may take to answer before the SDK tries again. */
const HANDSHAKE_MS = 10_000;
/** How often the engine is asked whether it is still there. */
const PING_MS = 20_000;
/** As many questions in a row with no sign of life end the connection. */
const SILENT_AT_MOST = 3;
/** What the slowest line a push may use carries in a millisecond: 0.2 Mbit/s. */
const SLOWEST_BYTES_PER_MS = 25;

/** What opens a socket: the web view's own, until the desktop app says otherwise. */
interface Opens {
  socket: (address: string) => Pick<WebSocket, "close" | "readyState">;
}

const opens: Opens = {
  socket: (address) => new globalThis.WebSocket(address),
};

/** Stands where the SDK says `WebSocket`: the class as it is, but for how one is opened. */
export const EngineSocket = new Proxy(globalThis.WebSocket, {
  construct: (_socket, [address]: [string | URL]) =>
    opens.socket(String(address)),
});

/**
 * Connects as a program from now on. For Obsidian's desktop app only: a phone has no Node. The web
 * view closes its sockets when the computer sleeps; a program's would stay open towards an engine
 * that has long forgotten it, so it is asked every `pingMs` and closed when nothing comes back.
 *
 * A question waits behind what was sent before it, and some of that waits in the computer's own
 * network buffers, where nobody sees it. So each question says how much had been sent by then, the
 * answer says it back, and what no answer has covered yet gets the time a slow line needs for it.
 * Anything the engine sends is a sign of life too.
 */
export const connectAsProgram = async (pingMs = PING_MS) => {
  // Loaded here and not above: loading it asks for Node's modules, which a phone does not have.
  const { default: NodeSocket } = await import("ws");
  opens.socket = (address) => {
    const socket = new NodeSocket(address, {
      handshakeTimeout: HANDSHAKE_MS,
      perMessageDeflate: false,
    });
    // Bytes sent, and how many of them the engine is known to have.
    let sent = 0;
    let arrived = 0;
    let silent = 0;
    const send = socket.send.bind(socket);
    socket.send = (data: ArrayBuffer | Blob | string) => {
      sent += new Blob([data]).size;
      send(data);
    };
    const asking = setInterval(() => {
      if (socket.readyState !== EngineSocket.OPEN) {
        return;
      }
      const stillLeaving = (sent - arrived) / (SLOWEST_BYTES_PER_MS * pingMs);
      if (silent >= SILENT_AT_MOST + stillLeaving) {
        socket.terminate();
        return;
      }
      silent += 1;
      socket.ping(String(sent));
    }, pingMs);
    socket.on("pong", (question) => {
      silent = 0;
      const upTo = Number(new TextDecoder().decode(question));
      if (upTo > arrived) {
        arrived = upTo;
      }
    });
    socket.addEventListener("message", () => {
      silent = 0;
    });
    socket.addEventListener("close", () => {
      clearInterval(asking);
    });
    return socket;
  };
};

export { EngineSocket as WebSocket };
