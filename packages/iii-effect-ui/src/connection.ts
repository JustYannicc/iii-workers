// Whether the console tab's engine connection is up, for a write that must not go out late. The
// browser SDK queues a call made while it is disconnected and sends it once it is back, after the
// caller's timeout has given up on it, so a pasted key could reach the engine long after the
// person did. A write that carries one checks `requireConnected` first and is refused at once.
import type { ExtensionIii } from "@iii-dev/console-ui";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { AtomRegistry } from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";

import { consoleClient } from "./page.ts";

/** The browser SDK's connection states (`IIIConnectionState`), as the console hands them over. */
export const ConnectionStates = Schema.Literals([
  "disconnected",
  "connecting",
  "connected",
  "reconnecting",
  "failed",
]);
export type ConnectionState = typeof ConnectionStates.Type;

const decodeState = Schema.decodeUnknownOption(ConnectionStates);

/**
 * Listens to the console's connection, handing over each state it says, decoded (`undefined` for
 * a value that is none of the five); its remover, or undefined on a console that has no listener
 * (an older one) or whose listener throws.
 */
const listenTo = (
  iii: ExtensionIii,
  onState: (state: ConnectionState | undefined) => void
): (() => void) | undefined => {
  try {
    return iii.addConnectionStateListener((value) => {
      onState(Option.getOrUndefined(decodeState(value)));
    });
  } catch {
    return undefined;
  }
};

/**
 * The console tab's connection as it last said it, decoded; `undefined` while it is not known:
 * before its first event, after a value that is none of the five states, and on a console with no
 * listener. The SDK fires the current state on subscribe, so a page knows it from the start.
 */
export const connectionState: Atom.Atom<ConnectionState | undefined> =
  Atom.make((get): ConnectionState | undefined => {
    const iii = get(consoleClient);
    if (iii === undefined) {
      return undefined;
    }
    // The current state arrives during the subscribe, before this read has returned a value.
    let subscribing = true;
    let first: ConnectionState | undefined;
    const remove = listenTo(iii, (state) => {
      if (subscribing) {
        first = state;
      } else {
        get.setSelf(state);
      }
    });
    subscribing = false;
    if (remove !== undefined) {
      get.addFinalizer(remove);
    }
    return first;
  }).pipe(Atom.keepAlive);

/** Whether the console tab is connected: true for `"connected"` alone, never assumed. */
export const connected: Atom.Atom<boolean> = Atom.make(
  (get) => get(connectionState) === "connected"
).pipe(Atom.keepAlive);

/** A write refused because the console tab is not connected; nothing was sent. */
export class ConsoleNotConnected extends Data.TaggedError(
  "ConsoleNotConnected"
)<{
  /** What the console last said, or `undefined` when it is not known. */
  readonly state: ConnectionState | undefined;
}> {}

/**
 * Succeeds when the console tab is connected, and fails at once with `ConsoleNotConnected`
 * otherwise. Put it before anything a write does, so a refused write sends and takes nothing.
 */
export const requireConnected: Effect.Effect<
  void,
  ConsoleNotConnected,
  AtomRegistry
> = Effect.gen(function* checkConnected() {
  const state = (yield* AtomRegistry).get(connectionState);
  if (state !== "connected") {
    return yield* new ConsoleNotConnected({ state });
  }
});
