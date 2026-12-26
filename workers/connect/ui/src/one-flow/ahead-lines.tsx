// The lines under an account for what a worker asked for ahead: the account works all the while, so
// none of them is its state. An email in one stands under its cover.
import { Button } from "console-blocks/ui/button";

import { QUIET } from "../look.ts";
import type { AheadAt, AskedFor } from "./ahead.ts";
import { AS_LINK } from "./check-now.tsx";
import { Covered } from "./covered.tsx";

const NONE: readonly AskedFor[] = [];

export const AheadLines = ({
  asked = NONE,
  called,
  locked,
  onGive,
}: {
  readonly asked: readonly AskedFor[] | undefined;
  /** What the account is called, for a reader who cannot see its row. */
  readonly called: string;
  readonly locked: boolean;
  /** Opens the dialog that asks for it. */
  readonly onGive: (at: AheadAt) => void;
}) =>
  asked.map(({ aloud, at, said, whose }) => (
    <span
      className={`${QUIET} flex flex-wrap items-center gap-x-2 wrap-anywhere`}
      key={`${at.service}:${at.input}`}
    >
      <span className="min-w-0">
        <Covered called={whose} text={said} />
      </span>
      <Button
        aria-label={`Give ${aloud}: ${called}`}
        className={AS_LINK}
        disabled={locked}
        onClick={() => {
          onGive(at);
        }}
        size="sm"
        variant="link"
      >
        Give
      </Button>
    </span>
  ));
