// `ws` as the plugin uses it (tsconfig.json, `paths`): a WebSocket with options and pings. Its
// published types bring all of Node's with them, and the plugin's type check must go on refusing
// Node.
interface Options {
  readonly handshakeTimeout: number;
  readonly perMessageDeflate: boolean;
}

interface Pinging extends WebSocket {
  /** An answer carries what its question said. */
  readonly on: (
    event: "pong",
    heard: (question: Uint8Array) => void
  ) => Pinging;
  readonly ping: (question: string) => void;
  /** Closes at once, without asking the other side. */
  readonly terminate: () => void;
}

declare const NodeSocket: new (address: string, options: Options) => Pinging;

export default NodeSocket;
