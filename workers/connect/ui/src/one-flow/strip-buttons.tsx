// The buttons of a sign-in that is open on its service's row.
import { Button } from "console-blocks/ui/button";
import { useAtomValue } from "iii-effect-ui/react";

import { endingSignIns } from "../state.ts";
import type { OpenSignInRow } from "../suites.ts";

/** What to do about an open sign-in: each button only where it can do what it says. */
export const StripButtons = ({
  busy,
  onCancel,
  onFinish,
  onOpen,
  onOwnBrowser,
  onPrivate,
  onStartOver,
  open,
  which,
}: {
  readonly busy: boolean;
  readonly onCancel: (() => void) | undefined;
  readonly onFinish: (() => void) | undefined;
  readonly onOpen: (() => void) | undefined;
  /** Hands over the sign-in of the person's own browser instead; none where the site takes none. */
  readonly onOwnBrowser: (() => void) | undefined;
  readonly onPrivate: (() => void) | undefined;
  readonly onStartOver: (() => void) | undefined;
  /** The website sign-in connect keeps, where it is one. */
  readonly open: OpenSignInRow | undefined;
  readonly which: string;
}) => {
  const ending = useAtomValue(endingSignIns);
  return (
    <div className="flex flex-wrap gap-2">
      {onFinish !== undefined && (
        <Button
          aria-label={`I'm signed in to ${which}`}
          disabled={busy}
          onClick={onFinish}
          size="sm"
        >
          I&apos;m signed in
        </Button>
      )}
      {onOpen !== undefined && (
        <Button
          aria-label={`Open the tab of the ${which} sign-in`}
          onClick={onOpen}
          size="sm"
          variant="outline"
        >
          Open the tab
        </Button>
      )}
      {onStartOver !== undefined && (
        <Button
          aria-label={`Try the ${which} sign-in again`}
          onClick={onStartOver}
          size="sm"
          variant="outline"
        >
          Try again
        </Button>
      )}
      {onPrivate !== undefined && (
        <Button
          aria-label={`Use a private tab for the ${which} sign-in`}
          onClick={onPrivate}
          size="sm"
          variant="ghost"
        >
          Use a private tab
        </Button>
      )}
      {onOwnBrowser !== undefined && (
        <Button
          aria-label={`Use the ${which} sign-in from your own browser`}
          // In a narrow column its words wrap: they are longer than the card is wide.
          className="h-auto min-h-7 max-w-full py-1 text-left whitespace-normal"
          onClick={onOwnBrowser}
          size="sm"
          variant="ghost"
        >
          Use the sign-in from your own browser
        </Button>
      )}
      {onCancel !== undefined && (
        <Button
          aria-label={`Cancel the ${which} sign-in`}
          // Pressed already, and connect has not answered yet.
          disabled={open?.id !== undefined && ending.includes(open.id)}
          onClick={onCancel}
          size="sm"
          variant="ghost"
        >
          Cancel
        </Button>
      )}
    </div>
  );
};
