// What iii's workers told the person, for the console page. notify keeps it and sends it to their
// device. Here it is whole, and stands until it is over, also when it never reached the device.
import { Effect, Option } from "effect";
import { call, EvlogLogger, implement, saidOnce } from "iii-effect";
import { deliveryStatus, notices as standing } from "notify/contracts";

import { reachOf } from "./access.ts";
import { notices } from "./contracts.ts";
import type { PhoneState } from "./contracts.ts";

/** Whether this installation sends notices to a device, for when notify itself cannot say. */
const usesDevice = () => process.env.NOTIFY_BACKEND === "ntfy";

const phoneState = Effect.gen(function* readState() {
  const answer = yield* call(
    deliveryStatus,
    {},
    { timeout: "10 seconds" }
  ).pipe(saidOnce("inbox reading what became of notices", { say: "kind" }));
  if (Option.isNone(answer)) {
    return { state: usesDevice() ? "unavailable" : "off" } as const;
  }
  const { device, expired, pending, retrying, storageFailure, unknown } =
    answer.value;
  return device
    ? ({
        expired,
        pending,
        retrying,
        state: "read",
        storageFailure,
        unknown,
      } as const)
    : ({ state: "off" } as const);
});

export const noticesLive = implement(notices, () =>
  Effect.gen(function* standingNotices() {
    // The console page gets them as it gets what waits in chats: without a grant.
    yield* reachOf("readers");
    const [told, phone] = yield* Effect.all(
      [
        call(standing, {}, { timeout: "10 seconds" }).pipe(
          saidOnce("inbox reading the notices that stand", { say: "kind" })
        ),
        phoneState,
      ],
      { concurrency: 2 }
    );
    const answer = Option.getOrUndefined(told);
    const list = answer?.notices;
    const leftOut = answer?.left_out ?? 0;
    (yield* EvlogLogger).set({
      notices: { count: list?.length ?? null, phone: phone.state },
    });
    const state: PhoneState = phone;
    return list === undefined
      ? { leftOut, phone: state }
      : { leftOut, notices: list, phone: state };
  })
);
