// After a sign-in that asked for several things and was refused, or may have been: a provider can
// refuse on its own page and send nobody back. It names what only some accounts can use and goes on
// without it.
import { Button } from "console-blocks/ui/button";
import type { ReactNode } from "react";

import { likelyRefused, namesIn } from "../choices.ts";
import type { ServiceChoice, SignInInput, SuiteRow } from "../suites.ts";

/** What was asked for and may be why, as long as something else was asked for too. */
export const likelyIn = (
  suite: SuiteRow,
  asked: SignInInput
): readonly ServiceChoice[] => {
  const likely = likelyRefused(suite, asked);
  return likely.length < (asked.services?.length ?? 0) ? likely : [];
};

const Offer = ({
  children,
  onPress,
  press,
  said,
}: {
  readonly children?: ReactNode;
  readonly onPress: () => void;
  readonly press: string;
  readonly said?: string | undefined;
}) => (
  <div className="flex flex-col items-start gap-2 border-t pt-3">
    {said !== undefined && (
      <p className="text-muted-foreground text-pretty">{said}</p>
    )}
    {children}
    <Button onClick={onPress} size="sm" type="button" variant="outline">
      {press}
    </Button>
  </div>
);

const reasonFor = (suite: SuiteRow, likely: readonly ServiceChoice[]) =>
  `If ${suite.name} refused it, the likely reason is ${namesIn(likely.map(({ name }) => name))}. Not every account can use ${likely.length === 1 ? "it" : "them"}.`;

/** Beside a sign-in that waits: the same one without what may be why, or the list again. */
export const LessWhileWaiting = ({
  children,
  likely,
  onChoose,
  onLess,
  suite,
}: {
  /** Where the one without it goes. */
  readonly children: ReactNode;
  readonly likely: readonly ServiceChoice[];
  readonly onChoose: () => void;
  readonly onLess: () => void;
  readonly suite: SuiteRow;
}) =>
  likely.length === 0 ? (
    <Offer
      onPress={onChoose}
      press="Choose less"
      said={`If ${suite.name} refused it, choose less.`}
    />
  ) : (
    <Offer
      onPress={onLess}
      press={`Go on without ${namesIn(likely.map(({ name }) => name))}`}
      said={reasonFor(suite, likely)}
    >
      {children}
    </Offer>
  );

/** In the form after a refusal: takes out what may be why. Nothing once it is out. */
export const LessInForm = ({
  known,
  likely,
  onTakeOut,
  suite,
}: {
  /** Whether the form says already why it was refused: then it names no other reason. */
  readonly known: boolean;
  /** What may be why and is still ticked. */
  readonly likely: readonly ServiceChoice[];
  readonly onTakeOut: () => void;
  readonly suite: SuiteRow;
}) =>
  likely.length === 0 ? null : (
    <Offer
      onPress={onTakeOut}
      press={`Take out ${namesIn(likely.map(({ name }) => name))}`}
      said={known ? undefined : reasonFor(suite, likely)}
    />
  );
