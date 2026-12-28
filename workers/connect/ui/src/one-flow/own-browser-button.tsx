// Offered after a website's sign-in failed or was not confirmed, for a site that takes one.
import { Button } from "console-blocks/ui/button";

export const OwnBrowserButton = ({
  called,
  onPress,
}: {
  /** The account it is for, where the row has several. */
  readonly called?: string;
  /** None where it is not offered. */
  readonly onPress: (() => void) | undefined;
}) =>
  onPress === undefined ? null : (
    <Button
      aria-label={
        called === undefined
          ? undefined
          : `Use the sign-in from your own browser: ${called}`
      }
      // In a narrow column its words wrap: they are longer than the card is wide.
      className="h-auto min-h-7 max-w-full py-1 text-left whitespace-normal"
      onClick={onPress}
      size="sm"
      variant="outline"
    >
      Use the sign-in from your own browser
    </Button>
  );
