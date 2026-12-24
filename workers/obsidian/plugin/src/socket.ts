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

/** Connects as a program from now on. For Obsidian's desktop app only: a phone has no Node. */
export const connectAsProgram = async () => {
  // Loaded here and not above: loading it asks for Node's modules, which a phone does not have.
  const { default: NodeSocket } = await import("ws");
  opens.socket = (address) =>
    new NodeSocket(address, {
      handshakeTimeout: HANDSHAKE_MS,
      perMessageDeflate: false,
    });
};

export { EngineSocket as WebSocket };
