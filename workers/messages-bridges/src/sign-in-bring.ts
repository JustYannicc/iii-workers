// The cookies of a sign-in the person has in their own browser, from connect's page: they wait in
// iii's secrets, this worker their only reader, for the sign-in that connect starts next
// (sign-in-waiting.ts). Only the cookies the network's bridge asks for are taken.
import { fromConnect, StepUnavailable } from "connect/worker-steps";
import { Effect } from "effect";
import { implement } from "iii-effect";

import { bring, dropBrought } from "./contracts.ts";
import { Machine } from "./machine.ts";
import { networkOf } from "./networks/index.ts";
import { note } from "./shared.ts";
import { dropWaiting, keepWaiting } from "./sign-in-waiting.ts";
import { ENDS } from "./sign-in-words.ts";
import { bridgeForRow } from "./sign-in.ts";

export const bringLive = implement(
  bring,
  ({ secret_cookies: cookies, service }) =>
    Effect.gen(function* bringing() {
      yield* fromConnect;
      const { bridges } = yield* Machine;
      const bridge = bridgeForRow(bridges, service);
      const network = bridge && networkOf(bridge.network);
      const names = network?.browserSignIn?.cookies;
      if (network === undefined || names === undefined) {
        return { refused: { why: ENDS.noNetwork() } };
      }
      const taken = new Map(
        cookies.flatMap(({ name, value }) =>
          names.includes(name) && value !== "" ? [[name, value] as const] : []
        )
      );
      yield* note({ brought: taken.size, network: network.network });
      if (taken.size < names.length) {
        return { refused: { why: ENDS.ownIncomplete(network.label) } };
      }
      const mark = yield* keepWaiting(
        network.network,
        JSON.stringify(Object.fromEntries(taken))
      ).pipe(
        // Never the secrets worker's words: only that it could not be kept.
        Effect.mapError(
          () => new StepUnavailable({ reason: ENDS.ownUnread(network.label) })
        )
      );
      const brought = { brought: true } as const;
      return mark === undefined ? brought : { ...brought, mark };
    })
);

export const dropBroughtLive = implement(dropBrought, ({ mark, service }) =>
  Effect.gen(function* dropping() {
    yield* fromConnect;
    const { bridges } = yield* Machine;
    const bridge = bridgeForRow(bridges, service);
    if (
      bridge === undefined ||
      networkOf(bridge.network).browserSignIn === undefined
    ) {
      return { dropped: false };
    }
    const dropped = yield* dropWaiting(bridge.network, mark);
    yield* note({ dropped, network: bridge.network });
    return { dropped };
  })
);
