// A backend's integration test can exercise the hub, including the approval of a text send,
// without a database, storage or any other backends.
import { Effect, Layer, Option, Schema } from "effect";
import { RateLimiter } from "effect/persistence";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { engineInfo, GateStandIn } from "person-approval/testing";

import { backendContracts } from "../src/backend.ts";
import { listFunctions } from "../src/backends.ts";
import { send } from "../src/contracts.ts";
import { describeProfileLive, describeSendLive } from "../src/describe.ts";
import { Buckets } from "../src/environment.ts";
import { historyOffLayer } from "../src/history-state.ts";
import { knownLayer } from "../src/networks.ts";
import { OwnChats } from "../src/own.ts";
import { accountsListLive, chatsGetLive } from "../src/reads.ts";
import { settings } from "../src/settings.ts";
import { sendLive } from "../src/writes.ts";

export const hubWith = (state: MemoryState, backend: string) => {
  const events: WideEvent[] = [];
  const gate = new GateStandIn();
  const session = "test-session";
  const { accounts } = backendContracts(backend);
  const layer = serve(
    accountsListLive,
    chatsGetLive,
    describeProfileLive,
    describeSendLive,
    sendLive,
    gate.consume,
    engineInfo(true),
    implement(listFunctions, () =>
      Effect.succeed({ functions: [{ function_id: accounts.id }] })
    )
  ).pipe(
    Layer.provide(historyOffLayer),
    Layer.provide(knownLayer),
    Layer.provide(Layer.succeed(OwnChats, [])),
    Layer.provide(
      Layer.succeed(Buckets, { attachments: Option.none(), sendFrom: [] })
    ),
    Layer.provide(
      RateLimiter.layer.pipe(Layer.provide(RateLimiter.layerStoreMemory))
    ),
    Layer.provide(settings.of(Schema.decodeUnknownSync(settings.schema)({}))),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "harness" },
        name: "messages",
        onEvent: (event) => {
          events.push(event);
        },
        state,
      })
    )
  );
  return {
    events,
    layer,
    approvedSend: (input: typeof send.input.Type) => {
      gate.allow(send, input, session);
      return call(send, input, { metadata: { __harness_session: session } });
    },
  };
};
