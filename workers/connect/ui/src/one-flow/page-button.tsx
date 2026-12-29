// The button of an account that leads to a page of its own, such as the one that allows it.
import { Button } from "console-blocks/ui/button";
import type { ReactNode } from "react";

import type { Called } from "../called.ts";

/** Whether an address names the account by a name made from its email. */
const givesAway = (url: string, called: Called | undefined): boolean =>
  called?.made?.includes(URL.parse(url)?.searchParams.get("account") ?? "") ===
  true;

/**
 * A link, so that it can be copied and opened as any other. A browser shows where a link leads, and
 * the page's text holds it: one whose address gives the account away opens its page by a press.
 */
export const PageButton = ({
  called,
  children,
  label,
  onOpen,
  size,
  url,
  variant,
}: {
  readonly called: Called | undefined;
  readonly children: ReactNode;
  /** What a screen reader hears, where that is more than its text. */
  readonly label?: string;
  readonly onOpen?: (() => void) | undefined;
  readonly size?: "sm";
  readonly url: string;
  readonly variant?: "outline";
}) =>
  givesAway(url, called) ? (
    <Button
      aria-label={label}
      onClick={() => {
        onOpen?.();
        window.open(url, "_blank", "noopener,noreferrer");
      }}
      size={size}
      variant={variant}
    >
      {children}
    </Button>
  ) : (
    <Button
      nativeButton={false}
      render={
        <a
          aria-label={label}
          href={url}
          onClick={onOpen}
          rel="noopener noreferrer"
          target="_blank"
        >
          {children}
        </a>
      }
      size={size}
      variant={variant}
    />
  );
