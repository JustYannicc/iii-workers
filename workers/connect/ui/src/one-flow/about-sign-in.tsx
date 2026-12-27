// What the dialog says beside a sign-in: where it goes before it starts, and how to go on with less
// when it asked for several things and the service refused, or may have.
import { useAtomValue } from "iii-effect-ui/react";

import { saysAppLacksRights } from "../failure-words.ts";
import { askedLast } from "../state.ts";
import type { AccountRow, SuiteRow } from "../suites.ts";
import type { Flow } from "./flow.ts";
import { LessInForm, LessWhileWaiting, likelyIn } from "./less.tsx";
import { ReviewLines, useReview } from "./review.tsx";
import type { Reviewed } from "./review.tsx";
import type { App, Given } from "./service.ts";
import { signInFrom } from "./to-connect.ts";
import { askedAs, onNow } from "./uses.ts";

/** Whether the form says already that the app may lack rights. */
const saysWhy = ({ step }: Flow, name: string): boolean =>
  step.at === "ask" &&
  step.said !== undefined &&
  saysAppLacksRights(step.said, name);

export const AboutSignIn = ({
  app,
  flow,
  givenFor,
  onChoose,
  onLess,
  onTakeOut,
  reviewed,
  row,
  saidLater,
  suite,
}: {
  /** The app it goes through. */
  readonly app: App | undefined;
  readonly flow: Flow;
  /** What the sign-in would be started with, leaving these out. */
  readonly givenFor: (leftOut: readonly string[]) => Given;
  readonly onChoose: () => void;
  readonly onLess: (given: Given, reviewed: Reviewed) => void;
  readonly onTakeOut: (leftOut: readonly string[]) => void;
  /** The sign-in as the dialog has it now. */
  readonly reviewed: Reviewed;
  readonly row: AccountRow | undefined;
  /** The address said beside a sign-in that waits, once nobody came back for a while. */
  readonly saidLater: string | undefined;
  readonly suite: SuiteRow;
}) => {
  const last = useAtomValue(askedLast).get(suite.id);
  const asked =
    last !== undefined && last.input.account === askedAs(suite, row?.account)
      ? last
      : undefined;
  const waits = flow.step.at === "waiting";
  // One that is on by now was not refused, and cannot be taken out here.
  const on = row === undefined ? [] : onNow(suite, row);
  const likely =
    asked === undefined
      ? []
      : likelyIn(suite, asked.input).filter(({ id }) => !on.includes(id));
  const less = [...new Set([...flow.leftOut, ...likely.map(({ id }) => id)])];
  const given = givenFor(less);
  // Asked for before the press, so the press itself opens the service's page.
  const without = useReview(
    suite,
    waits && likely.length > 0 ? signInFrom(suite, row, given).input : undefined
  );
  if (waits) {
    return asked === undefined ? null : (
      <LessWhileWaiting
        likely={likely}
        onChoose={onChoose}
        onLess={() => {
          onLess(given, without);
        }}
        suite={suite}
      >
        <ReviewLines
          app={app}
          reviewed={without}
          row={row}
          saidBeside={saidLater}
          suite={suite}
        />
      </LessWhileWaiting>
    );
  }
  return (
    <>
      <ReviewLines app={app} reviewed={reviewed} row={row} suite={suite} />
      {asked?.refused === true && (
        <LessInForm
          known={saysWhy(flow, suite.name)}
          likely={likely.filter(({ id }) => !flow.leftOut.includes(id))}
          onTakeOut={() => {
            onTakeOut(less);
          }}
          suite={suite}
        />
      )}
    </>
  );
};
