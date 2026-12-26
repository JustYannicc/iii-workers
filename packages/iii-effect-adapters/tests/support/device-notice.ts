// The notify worker's queue as a worker that warns through `noticeToDevice` meets it, for that
// worker's tests: what it was handed, and what it answers, set while the test runs.
import { Effect } from "effect";
import { implement, memoryState, serve } from "iii-effect";
import { stateSet, stateSwap, stateTake } from "iii-effect/state";

import {
  queueNotice,
  queueStatus,
  queueWithdraw,
} from "../../src/device-notice.ts";
import type { DeviceNotice, QUEUE_REFUSALS } from "../../src/device-notice.ts";

type Refusal = (typeof QUEUE_REFUSALS)[number];

export interface DeviceQueue {
  /** What it answers a notice with: that a device has it, or a failure of the queue's. */
  answer: "accepted" | Refusal;
  /** Whether it hands on to a device; left out as a queue from before it said so. */
  device: boolean | undefined;
  /** Every notice it was handed, taken or not. */
  readonly handed: DeviceNotice[];
  /** The id of every notice it was asked to take back, done or not. */
  readonly takenBack: string[];
  /** Whether it can take one back now. */
  takesBack: boolean;
  /** Runs when it is asked to take one back, before it answers. */
  whenAskedBack: (() => void) | undefined;
}

/** A queue that is there and takes everything, until the test says otherwise. */
export const deviceQueue = () => {
  const queue: DeviceQueue = {
    answer: "accepted",
    device: true,
    handed: [],
    takenBack: [],
    takesBack: true,
    whenAskedBack: undefined,
  };
  const layer = serve(
    implement(queueStatus, () =>
      Effect.sync(() =>
        queue.device === undefined ? {} : { device: queue.device }
      )
    ),
    implement(queueNotice, (notice) =>
      Effect.suspend(() => {
        queue.handed.push(notice);
        return queue.answer === "accepted"
          ? Effect.succeed({ chat: "device", message: "receipt" })
          : Effect.fail({ _tag: queue.answer });
      })
    ),
    implement(queueWithdraw, ({ deliveryId }) =>
      Effect.suspend(() => {
        queue.takenBack.push(deliveryId);
        queue.whenAskedBack?.();
        return queue.takesBack
          ? Effect.succeed({ status: "withdrawn" })
          : Effect.fail({ _tag: "OutboxUnavailable" as const });
      })
    )
  );
  return { layer, queue };
};

/** What the writes of iii's state worker answer when they are done. */
const DONE = new Map<string, unknown>([
  [stateSet.id, { new_value: null, old_value: null }],
  [stateSwap.id, { swapped: true }],
  [stateTake.id, null],
]);

/**
 * iii's state in memory, for a worker that stops: from `stops` on, or after that many writes more,
 * nothing it writes is kept, so what is there when it `starts` again is what a stop at that moment
 * leaves.
 */
export const stoppableState = () => {
  const kept = memoryState();
  let left = Infinity;
  return {
    starts: () => {
      left = Infinity;
    },
    state: ((functionId, payload) => {
      if (DONE.has(functionId)) {
        left -= 1;
      }
      return DONE.has(functionId) && left < 0
        ? { value: DONE.get(functionId) }
        : kept(functionId, payload);
    }) satisfies ReturnType<typeof memoryState>,
    stops: (afterWrites = 0) => {
      left = afterWrites;
    },
  };
};
