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
/** The same while a push is still leaving: ten minutes, 12 MiB at 0.2 Mbit/s. */
const SILENT_WHILE_SENDING = 30;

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
 * that has long forgotten it, so it is asked every `pingMs` and closed when nothing comes back. A
 * question waits behind what is being sent, and how much of one push has left cannot be seen, so
 * while one is leaving it gets far longer. Anything the engine sends is a sign of life too.
 */
export const connectAsProgram = async (pingMs = PING_MS) => {
  // Loaded here and not above: loading it asks for Node's modules, which a phone does not have.
  const { default: NodeSocket } = await import("ws");
  opens.socket = (address) => {
    const socket = new NodeSocket(address, {
      handshakeTimeout: HANDSHAKE_MS,
      perMessageDeflate: false,
    });
    // Questions without a sign of life: since the last push left, and while one is leaving.
    let silent = 0;
    let leaving = 0;
    const alive = () => {
      silent = 0;
      leaving = 0;
    };
    const asking = setInterval(() => {
      if (socket.readyState !== EngineSocket.OPEN) {
        return;
      }
      if (silent >= SILENT_AT_MOST || leaving >= SILENT_WHILE_SENDING) {
        socket.terminate();
        return;
      }
      if (socket.bufferedAmount > 0) {
        silent = 0;
        leaving += 1;
      } else {
        silent += 1;
        leaving = 0;
      }
      socket.ping();
    }, pingMs);
    socket.on("pong", alive);
    socket.addEventListener("message", alive);
    socket.addEventListener("close", () => {
      clearInterval(asking);
    });
    return socket;
  };
};

export { EngineSocket as WebSocket };
