// The health layer's stand-in for a source's own tests, with no engine and no database: drive the
// source's pull from the start until it says there is no more, and check every answer the way the
// layer would take it.
//
//   import { drainPull } from "health/testing";
//   const pulled = await run(drainPull("example"));
//   assert.deepEqual(pulled.refused, []);
import { Effect } from "effect";
import { call } from "iii-effect";

import { pullContract } from "./contracts.ts";
import type { HealthRecord, PullOutput, Window } from "./contracts.ts";
import { toRows } from "./rows.ts";

export interface Drained {
  /** Every answer, in order. */
  readonly answers: readonly PullOutput[];
  /** Every record handed in, in order. */
  readonly records: readonly HealthRecord[];
  /** Every window declared whole. */
  readonly complete: readonly Window[];
  /** The records the layer would refuse, with why: a unit a kind does not take, an end before a start. */
  readonly refused: readonly {
    readonly record: HealthRecord;
    readonly reason: string;
  }[];
  /** The cursor of the last answer: pass it to `drainPull` to go on from there. */
  readonly cursor: string | undefined;
}

/**
 * Calls `<provider>::health::pull` from `cursor` (the start unless given) until it answers
 * `more: false`, at most `pages` times (100 unless given), and gathers what it handed in. A source
 * that is still saying `more` after that many answers fails the test: it would never finish.
 * `zone` is the time zone the layer places a record in when it names none (UTC unless given).
 */
export const drainPull = (
  provider: string,
  options: {
    readonly cursor?: string;
    readonly pages?: number;
    readonly zone?: string;
  } = {}
) =>
  Effect.gen(function* drainPullRun() {
    const contract = pullContract(provider);
    const answers: PullOutput[] = [];
    let { cursor } = options;
    for (let page = 0; page < (options.pages ?? 100); page += 1) {
      const answer = yield* call(
        contract,
        cursor === undefined ? {} : { cursor }
      );
      answers.push(answer);
      ({ cursor } = answer);
      if (!answer.more) {
        const records = answers.flatMap((one) => one.records);
        const rows = toRows(records, options.zone ?? "UTC");
        return {
          answers,
          complete: answers.flatMap((one) => one.complete ?? []),
          cursor,
          records,
          refused: rows.refused.flatMap(({ index, reason }) => {
            const record = records[index];
            return record === undefined ? [] : [{ reason, record }];
          }),
        } satisfies Drained;
      }
    }
    return yield* Effect.die(
      new Error(
        `${provider}::health::pull still had more after ${options.pages ?? 100} answers`
      )
    );
  });
