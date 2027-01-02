// A run of an automation that reads mail and the like, looked at again before each call it makes: as its
// own record has the steps, and with what the call really sends.
import { Effect, Option, Schema } from "effect";

import { filledAccounts } from "./named-account.ts";
import { ASK } from "./next.ts";
import type { NextCall } from "./next.ts";
import { judgeCall } from "./only-reads.ts";
import { judgeAccount } from "./private-accounts.ts";
import {
  hasItsForms,
  privateProblems,
  readsPrivately,
} from "./private-reads.ts";
import type { Run } from "./store.ts";

const BY_HAND =
  "It reads what its event names, and it was started by hand, so there is no event of its own. Nothing was read.";

/** What keeps a run's steps from what it may be made of. An event somebody gave by hand names nothing. */
export const runProblems = ({
  byHand = true,
  steps,
  trigger = { kind: "byHand" },
}: Run): readonly string[] => {
  const problems = privateProblems({ steps, trigger });
  const isGiven = byHand && trigger.kind === "event";
  return problems.length === 0 &&
    isGiven &&
    privateProblems({ steps, trigger: { kind: "byHand" } }).length > 0
    ? [BY_HAND]
    : problems;
};

/** An `ask` step's call, as `next.ts` makes it. */
const readQuestions = Schema.decodeUnknownOption(
  Schema.Struct({
    questions: Schema.Array(
      Schema.Struct({
        header: Schema.String,
        options: Schema.Json,
        question: Schema.String,
      })
    ),
  })
);

/** A question of a run that read mail says who asks: on its card only the step's title would stand. */
const named = (run: Run, next: NextCall): NextCall => {
  const asked =
    next.function === ASK && readsPrivately(run.steps)
      ? Option.getOrUndefined(readQuestions(next.payload))
      : undefined;
  return asked === undefined
    ? next
    : {
        ...next,
        payload: {
          questions: asked.questions.map(({ question, ...card }) => ({
            ...card,
            question: `The automation "${run.name}" asks: ${question}`,
          })),
        },
      };
};

/** `judgeCall`, and before it what holds for a run that reads what strangers write. */
export const judgeRun = (run: Run, next: NextCall) =>
  Effect.gen(function* judgeOne() {
    const [problem] = [...runProblems(run), ...filledAccounts(run.steps)];
    if (problem !== undefined) {
      return { kind: "refused", why: problem } as const;
    }
    if (!hasItsForms(next.function, next.payload)) {
      return {
        kind: "refused",
        why: `${next.title}: what an earlier step gave is no id, key or time.`,
      } as const;
    }
    const account = yield* judgeAccount(run, next);
    return account.kind === "fine"
      ? yield* judgeCall(run.steps, named(run, next))
      : account;
  });
