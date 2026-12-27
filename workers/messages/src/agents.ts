// Which networks agents may read, and whether this call may read the others. Whoever runs the
// engine decides per network (the setting `agentsMayRead`). A network switched off is closed: the
// hub gives its chats, messages, people and files only to a console page whose call carries no
// harness session. Every other caller is refused, other workers and the command line
// included, since an agent can come through them and the engine names only the last caller.
//
// It fails closed: a call from no recognised caller is refused, a network without a name is
// closed, and until the stored settings have been read once every network is, because the
// defaults may be looser than what was stored.
import { Effect, Predicate } from "effect";
import { callerName, CONSOLE_PREFIX, CurrentInvocation } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  notSupported,
  NotSupported,
  NotWhatWasShown,
  Refused,
} from "./model.ts";
import { settings } from "./settings.ts";
import type { Settings } from "./settings.ts";

/** What iii's agent harness puts on the metadata of every call an agent makes. */
const HARNESS_SESSION = "__harness_session";

/** One switch of `agentsMayRead`. */
export type NetworkSwitch = keyof Settings["agentsMayRead"];

/** The networks with a switch of their own, by the names backends give them, in lower case. */
const SWITCHES: ReadonlyMap<string, NetworkSwitch> = new Map([
  ["signal", "signal"],
  ["telegram", "telegram"],
  ["twitter", "x"],
  ["whatsapp", "whatsapp"],
  ["x", "x"],
]);

/** The switch that decides for a network, by its name; any name not known is another network. */
export const switchOf = (network: string): NetworkSwitch =>
  SWITCHES.get(network.trim().toLowerCase()) ?? "otherNetworks";

/** Where the switch is, as every refusal says it. */
const WHERE =
  "whoever runs the engine changes that in the Messages settings (agentsMayRead)";

/** What this call may read. */
export interface Reader {
  /** Nothing is closed to it, so no network needs looking up. */
  readonly all: boolean;
  /** Whether a network is closed to it. */
  readonly closed: (network: string) => boolean;
  /** Whether that is what was decided; until the settings are read every network is closed. */
  readonly decided: boolean;
  /** Why, in words that name the network and nothing else. */
  readonly why: (network: string) => string;
}

/**
 * Whether the call is a console page's, and no agent's session made it. The hub never reads through
 * its own functions, so a worker under its name is not trusted either.
 */
const trusted = Effect.gen(function* asking() {
  const invocation = yield* CurrentInvocation;
  const named = invocation?.caller?.worker ?? "";
  if (
    !named.startsWith(CONSOLE_PREFIX) ||
    // The mark alone counts, whatever it holds: a session that does not read is no person.
    Predicate.hasProperty(invocation?.metadata, HARNESS_SESSION)
  ) {
    return false;
  }
  // Only a page's call waits for the engine's word on its connection.
  return (yield* callerName) !== undefined;
});

/** What the call being served may read, as the settings are now. */
export const reader: Effect.Effect<
  Reader,
  never,
  Effect.Services<typeof settings.get>
> = Effect.gen(function* deciding() {
  if (yield* trusted) {
    return { all: true, closed: () => false, decided: true, why: () => "" };
  }
  // Asked before the value: read the other way round, the defaults could pass for what is stored.
  const loaded = yield* settings.loaded;
  const { agentsMayRead } = yield* settings.get;
  return {
    all: loaded && Object.values(agentsMayRead).every(Boolean),
    closed: (network) =>
      !loaded || network.trim() === "" || !agentsMayRead[switchOf(network)],
    decided: loaded,
    why: (network) =>
      loaded
        ? `agents are not allowed to read ${network}, and this call could be an agent's; ${WHERE}`
        : `Messages has not read its settings yet, so agents are not allowed to read ${network} until it has; ${WHERE}`,
  };
});

export const refused = (reason: string) =>
  new Refused({ backend: manifest.name, reason, status: 403 });

/** Refuses a network that is closed to the call. */
export const mayRead = (network: string) =>
  Effect.gen(function* checking() {
    const { closed, why } = yield* reader;
    if (closed(network)) {
      return yield* refused(why(network));
    }
  });

/**
 * What to say when the hub could not tell the network, so the call is refused as if it were
 * closed. `kind` is a failure's name or code, never its words, which could quote the chat.
 */
export const uncheckedReason = (kind: string) =>
  `could not check which network this is on (${kind}), so it is treated as one agents are not allowed to read; ${WHERE}`;

export const unchecked = (kind: string) => refused(uncheckedReason(kind));

/**
 * For a write's checks: what the network has in place of what the call showed is not said to a
 * caller the network is closed to, only that they differ. It is a chat's title, a person's name.
 */
export const hidingFrom =
  (network: string) =>
  <A, E, R>(checks: Effect.Effect<A, E, R>) =>
    Effect.gen(function* hiding() {
      const { closed, why } = yield* reader;
      return yield* closed(network)
        ? checks.pipe(
            Effect.mapError((failed) =>
              failed instanceof NotWhatWasShown
                ? new NotWhatWasShown({
                    actual: `not said: ${why(network)}`,
                    field: failed.field,
                    id: failed.id,
                    shown: failed.shown,
                  })
                : failed
            )
          )
        : checks;
    });

/**
 * For an edit or a deletion: why a backend does not make it can say what the message is (deleted, not plain
 * text), its route included. A caller the network is closed to gets one answer for all of them.
 */
export const hidingWhy =
  (network: string) =>
  <A, E, R>(changing: Effect.Effect<A, E, R>) =>
    Effect.gen(function* hiding() {
      const { closed, why } = yield* reader;
      return yield* closed(network)
        ? changing.pipe(
            Effect.mapError((failed) =>
              failed instanceof NotSupported
                ? notSupported({
                    backend: failed.backend,
                    network,
                    operation: failed.operation,
                    route: "another_route",
                    why: `the person looks at the message in the network's own app; why it is not changed here is not said: ${why(network)}`,
                  })
                : failed
            )
          )
        : changing;
    });
