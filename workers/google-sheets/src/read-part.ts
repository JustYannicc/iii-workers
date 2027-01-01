// Measure the whole answer, including tab names, missed accounts and where to read on.
// When a single line cannot fit, returning no rows would send the caller round in circles.
import { AnswerTooLarge } from "connect/service";
import { Effect } from "effect";
import { bytesOf, MOST_BYTES } from "google-suite/answer-size";
import { EvlogLogger } from "iii-effect";

import { service } from "./service.ts";

interface Part {
  readonly rows: readonly (readonly unknown[])[];
  readonly truncated: boolean;
}

export const readPart = <P extends Part, A>(
  parts: readonly P[],
  total: number,
  shorten: (part: P, lines: number) => P,
  assemble: (kept: readonly P[]) => A
) =>
  Effect.gen(function* fit() {
    const take = (lines: number) => {
      let left = lines;
      const kept = parts.map((part) => {
        const count = Math.min(left, part.rows.length);
        left -= count;
        return count === part.rows.length ? part : shorten(part, count);
      });
      const answer = assemble(kept);
      return { answer, bytes: bytesOf(JSON.stringify(answer)), kept };
    };
    let high = parts.reduce((sum, part) => sum + part.rows.length, 0);
    let best = take(high);
    if (best.bytes > MOST_BYTES) {
      let low = Math.min(1, high);
      best = take(low);
      if (best.bytes > MOST_BYTES) {
        return yield* new AnswerTooLarge({
          bytes: best.bytes,
          most: MOST_BYTES,
          service: service.service.name,
        });
      }
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        const next = take(middle);
        if (next.bytes > MOST_BYTES) {
          high = middle;
        } else {
          best = next;
          low = middle;
        }
      }
    }
    const log = yield* EvlogLogger;
    const returned = best.kept.reduce(
      (sum, part) =>
        sum + part.rows.reduce((count, row) => count + row.length, 0),
      0
    );
    log.set({
      cells: {
        returned,
        total,
        truncated: best.kept.some((part) => part.truncated),
      },
    });
    return best.answer;
  });
