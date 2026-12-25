// What goes with an account beside its sign-in, for the dialog that asks before it is removed, and
// what ends when only some of its services are turned off. The words are connect's answer: nothing
// here knows a service or what it keeps.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { consoleRuntime } from "iii-effect-ui";
import { call } from "iii-effect/client";

import { accountRemovalCosts } from "../../src/contracts.ts";
import type { AccountRow, SuiteRow } from "./suites.ts";

/** What the dialog says below its text. */
export interface GoesToo {
  /** Still being asked: nothing is agreed to before the answer, or the end of the wait. */
  readonly asking: boolean;
  /** One line, or none. */
  readonly says?: string;
}

/** The longest Remove or Save waits. */
const WITHIN = "3 seconds";

const UNKNOWN = "iii couldn't find out whether something planned goes with it.";

/** For a question nothing else hangs on. */
export const nothingElse = Atom.make<GoesToo>({ asking: false });

/** The answer as its one line; no answer is an incomplete one. */
const goesToo = ({
  complete,
  says,
}: typeof accountRemovalCosts.output.Type): GoesToo => {
  const sentences = complete ? says : [...says, UNKNOWN];
  return sentences.length === 0
    ? { asking: false }
    : { asking: false, says: sentences.join(" ") };
};

const asked = Atom.family((key: string) => {
  const [service = "", account = "", ...off] = key.split(" ");
  const about = { account, service };
  return consoleRuntime
    .atom(
      call(
        accountRemovalCosts,
        off.length === 0 ? about : { ...about, turning_off: off }
      ).pipe(
        // The page's own clock: no button waits longer, whatever the connection does.
        Effect.timeout(WITHIN),
        Effect.orElseSucceed(() => ({ complete: false, says: [] })),
        Effect.map(goesToo)
      )
    )
    .pipe(
      Atom.map((result) =>
        Option.getOrElse(AsyncResult.value(result), (): GoesToo => ({
          asking: true,
        }))
      ),
      // Asked afresh each time the dialog opens or its choice changes, and only once while it stays.
      Atom.setIdleTTL(0)
    );
});

export const goesWith = (suite: SuiteRow, row: AccountRow) =>
  asked(`${suite.id} ${row.account}`);

/**
 * What ends when these services of the account are turned off and it stays. Each choice is a
 * question of its own, so an answer to an older one is never shown for it.
 */
export const endsWhenOff = (
  suite: SuiteRow,
  row: AccountRow,
  off: readonly string[]
) =>
  (suite.choices ?? []).some(
    ({ asksBeforeOff, id }) => asksBeforeOff === true && off.includes(id)
  )
    ? asked([suite.id, row.account, ...off].join(" "))
    : nothingElse;
