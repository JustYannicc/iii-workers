import { Data, Effect } from "effect";
import { latencyBucket } from "ledger/contracts";
import type { Delivery, Turn } from "ledger/contracts";
import { validate } from "ledger/ingest";

import type { Ticket } from "../routing/types.ts";
import type { AnswerUsage } from "./answer.ts";

export class InvalidAttempt extends Data.TaggedError("InvalidAttempt") {}
export type Admission = Pick<
  Ticket,
  "id" | "provider" | "model" | "peakStreams"
>;

// A malformed provider count cannot poison delivery of the entire batch.
const usable = (usage?: AnswerUsage) => {
  const valid =
    usage !== undefined &&
    [usage.input, usage.output, usage.cacheRead, usage.cacheWrite].every(
      (n) =>
        n === null || (Number.isSafeInteger(n) && n >= 0 && n <= 2_147_483_647)
    );
  return valid ? usage : undefined;
};

const measurements = (usage?: AnswerUsage) => {
  const answer = usable(usage);
  const input = answer?.input ?? null;
  const consistent =
    input === null ||
    (answer?.cacheRead ?? 0) + (answer?.cacheWrite ?? 0) <= input;
  return {
    input,
    output: answer?.output ?? null,
    cacheRead: consistent ? (answer?.cacheRead ?? null) : null,
    cacheWrite: consistent ? (answer?.cacheWrite ?? null) : null,
    latencyMs: latencyBucket(answer?.firstTokenMs ?? -1),
    generationMs: latencyBucket(answer?.generationMs ?? -1),
  };
};

export const provisional = (
  ticket: Admission,
  team: string,
  bucket: number,
  waitMs: number
) =>
  validate({
    deliveryId: ticket.id,
    turn: {
      ...measurements(),
      team,
      bucket,
      provider: ticket.provider,
      model: ticket.model,
      peakStreams: ticket.peakStreams,
      actualUsd: null,
      waitMs: latencyBucket(waitMs),
      status: "interrupted",
      final: true,
    },
  });

export interface PendingRow {
  readonly delivery: string;
  readonly turn: Turn;
  readonly bucket: number;
}

export const readPending = (row: PendingRow) =>
  Effect.gen(function* checkRow() {
    const delivery = yield* validate({
      deliveryId: row.delivery,
      turn: row.turn,
    });
    if (delivery.turn.bucket !== row.bucket) {
      return yield* new InvalidAttempt();
    }
    return delivery;
  });

export const completed = (
  delivery: Delivery,
  status: Turn["status"],
  final: boolean,
  usage?: AnswerUsage | "never_dispatched"
) =>
  validate({
    deliveryId: delivery.deliveryId,
    turn: {
      ...delivery.turn,
      ...(status === "denied" || usage === "never_dispatched"
        ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, actualUsd: 0 }
        : measurements(usage)),
      status,
      final,
    },
  });
