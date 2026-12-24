// Forgetting a play as an agent does it: the person's approval of exactly that call, with
// approval-gate's receipts standing in.
import { Effect } from "effect";
import { call } from "iii-effect";
import { GateStandIn } from "person-approval/testing";

import { forget, getPlay } from "../src/contracts.ts";
import { withWatching } from "../src/testing.ts";

export const gate = new GateStandIn();
/** The call as the agent harness makes it for a session, once the gate released it. */
export const fromSession = { metadata: { __harness_session: "s_1" } };

/** The layer with approval-gate's receipts standing in, every call the harness's. */
export const withGate = (
  providers: NonNullable<Parameters<typeof withWatching>[0]> = []
) =>
  withWatching([...providers, gate.consume], {}, undefined, {
    caller: { worker: "harness" },
  });

/** Reads a play, and forgets it with the person's approval of exactly that call. */
export const approvedForget = (id = "") =>
  Effect.gen(function* approving() {
    const play = yield* call(getPlay, { id });
    const input = {
      id,
      started_at_now: play.started_at,
      title_now: play.item.title,
    };
    gate.allow(forget, input, "s_1");
    return yield* call(forget, input, fromSession);
  });
