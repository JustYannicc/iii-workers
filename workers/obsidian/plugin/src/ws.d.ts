// `ws` as the plugin uses it (tsconfig.json, `paths`): a WebSocket with options. Its published types
// bring all of Node's with them, and the plugin's type check must go on refusing Node.
interface Options {
  readonly handshakeTimeout: number;
  readonly perMessageDeflate: boolean;
}

declare const NodeSocket: new (address: string, options: Options) => WebSocket;

export default NodeSocket;
