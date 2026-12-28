// Copies a text, and says so. The generated block's own CopyButton calls navigator.clipboard alone,
// which a browser gives only to a secure page: on a console opened at a plain http address it is
// undefined, and that button does nothing. This one copies as the console does, which falls back to
// the browser's older copy command, and when neither works it says to select the text instead.
import { copyText } from "@iii-dev/console-ui/format";
import { Button } from "console-blocks/ui/button";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const SHOWN_MS = 2000;

const SAID = { copied: "Copied", failed: "Select it to copy" } as const;

export const CopyButton = ({
  label = "Copy",
  onCopied,
  value,
}: {
  /** What it copies, for a screen reader: "Copy the redirect address". */
  readonly label?: string;
  /** Called once the text is on the clipboard, for a page that says more about it than this does. */
  readonly onCopied?: () => void;
  readonly value: string;
}) => {
  const [said, setSaid] = useState<keyof typeof SAID>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    []
  );
  const copy = async () => {
    const copied = await copyText(value);
    setSaid(copied ? "copied" : "failed");
    if (copied) {
      onCopied?.();
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setSaid(undefined);
    }, SHOWN_MS);
  };
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <span className="text-muted-foreground text-xs" role="status">
        {said === undefined ? "" : SAID[said]}
      </span>
      <Button
        aria-label={label}
        onClick={() => {
          void copy();
        }}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        {said === "copied" ? (
          <CheckIcon aria-hidden />
        ) : (
          <CopyIcon aria-hidden />
        )}
      </Button>
    </span>
  );
};
