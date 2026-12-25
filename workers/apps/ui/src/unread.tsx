// The automations could not be read: what the page does not show for it, and a way to try again.
import { BlockMessage } from "console-blocks/blocks/block-state";
import { Button } from "console-blocks/ui/button";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { CircleAlert } from "lucide-react";

import { notShown, readAgain } from "./state.ts";

/** Always in the page, so that a screen reader says what comes into it. */
export const Unread = () => {
  const missing = useAtomValue(notShown);
  const again = useAtomSet(readAgain);
  return (
    <output className="contents">
      {missing === undefined ? null : (
        <BlockMessage
          action={
            <Button
              onClick={() => {
                again(undefined);
              }}
              variant="outline"
            >
              Try again
            </Button>
          }
          description={`iii did not answer, so ${missing}.`}
          icon={<CircleAlert />}
          title="Your automations could not be read"
          tone="error"
        />
      )}
    </output>
  );
};
