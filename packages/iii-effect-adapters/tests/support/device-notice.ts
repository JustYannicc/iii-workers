// The notify worker's queue as a worker that warns through `noticeToDevice` meets it, for that
// worker's tests: what it was handed, and what it answers, set while the test runs.
import { Effect } from "effect";
import { implement, serve } from "iii-effect";

import { queueNotice, queueStatus } from "../../src/device-notice.ts";
import type { DeviceNotice, QUEUE_REFUSALS } from "../../src/device-notice.ts";

type Refusal = (typeof QUEUE_REFUSALS)[number];

export interface DeviceQueue {
  /** What it answers a notice with: that a device has it, or a failure of the queue's. */
  answer: "accepted" | Refusal;
  /** Whether it hands on to a device; left out as a queue from before it said so. */
  device: boolean | undefined;
  /** Every notice it was handed, taken or not. */
  readonly handed: DeviceNotice[];
}

/** A queue that is there and takes everything, until the test says otherwise. */
export const deviceQueue = () => {
  const queue: DeviceQueue = { answer: "accepted", device: true, handed: [] };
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
    )
  );
  return { layer, queue };
};
