// The device as an iii worker, through iii-browser-sdk, over the socket socket.ts chooses: the web
// view's own on a phone, a program's on a computer. It calls the vault's `markdown-notes::sync::*` functions and offers
// `markdown-notes-device::<id>::on-head`, which the vault calls when it moves: a hint to sync. The hint
// is at most once, so the plugin also syncs whenever the connection comes back.
import { registerWorker } from "iii-browser-sdk";

import type { Remote, Resolve } from "./types.ts";

/** What the vault answers to the call a `Remote` member makes. */
type Answer<K extends keyof Remote> = Awaited<ReturnType<Remote[K]>>;

export interface Engine {
  /** The address and device id this connection was opened with: a sync through it keeps them. */
  readonly url: string;
  readonly device: string;
  readonly remote: Remote;
  /** Settles a conflict as the person chose on this device. */
  readonly resolve: Resolve;
  /** Stops the connection. */
  readonly close: () => Promise<void>;
}

export const connectEngine = (options: {
  readonly url: string;
  readonly device: string;
  /** Called when the vault moved, and each time the connection is back. */
  readonly onHint: () => void;
  readonly onState?: (state: string) => void;
}): Engine => {
  const sdk = registerWorker(options.url, {
    workerName: `markdown-notes-device-${options.device}`,
  });
  // The hint returns at once: the sync runs on its own, and the vault does not wait for it.
  sdk.registerFunction(
    `markdown-notes-device::${options.device}::on-head`,
    () => {
      options.onHint();
      return {};
    }
  );
  sdk.addConnectionStateListener((state) => {
    options.onState?.(state);
    if (state === "connected") {
      options.onHint();
    }
  });
  return {
    close: async () => {
      await sdk.shutdown();
    },
    device: options.device,
    remote: {
      changes: async (input) =>
        await sdk.call<typeof input, Answer<"changes">>({
          function_id: "markdown-notes::sync::changes",
          payload: input,
        }),
      conflicts: async () =>
        await sdk.call<Record<string, never>, Answer<"conflicts">>({
          function_id: "markdown-notes::conflicts::list",
          payload: {},
        }),
      hello: async (input) =>
        await sdk.call<typeof input, Answer<"hello">>({
          function_id: "markdown-notes::sync::hello",
          payload: input,
        }),
      push: async (input) =>
        await sdk.call<typeof input, Answer<"push">>({
          function_id: "markdown-notes::sync::push",
          payload: input,
        }),
      read: async (input) =>
        await sdk.call<typeof input, Answer<"read">>({
          function_id: "markdown-notes::sync::read",
          payload: input,
        }),
      status: async (input) =>
        await sdk.call<typeof input, Answer<"status">>({
          function_id: "markdown-notes::sync::status",
          payload: input,
        }),
    },
    resolve: async (input) =>
      await sdk.call<typeof input, Awaited<ReturnType<Resolve>>>({
        function_id: "markdown-notes::conflicts::resolve",
        payload: input,
      }),
    url: options.url,
  };
};
