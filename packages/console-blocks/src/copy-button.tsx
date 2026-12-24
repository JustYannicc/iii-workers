// Copies a text, and says so. The generated block's own CopyButton calls navigator.clipboard alone,
// which a browser gives only to a secure page: on a console opened at a plain http address it is
// undefined, and that button does nothing. This one falls back to the browser's older copy command,
// and when neither works it says to select the text instead.
import { Button } from "console-blocks/ui/button";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const SHOWN_MS = 2000;

/** The copy command, on a field beside the button so a sheet's focus trap never sees focus leave. */
const copyByCommand = (text: string, beside: HTMLElement): boolean => {
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.setAttribute("aria-hidden", "true");
  field.tabIndex = -1;
  // On screen and one pixel large: a hidden field cannot be selected, and one off screen scrolls.
  field.style.cssText =
    "position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0";
  (beside.parentElement ?? document.body).append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    // oxlint-disable-next-line typescript/no-deprecated -- the only copy a page over plain http has
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    beside.focus({ preventScroll: true });
  }
};

/** Puts `text` on the clipboard, called in a click; whether it got there. For a button of one's own. */
export const copyText = async (
  text: string,
  beside: HTMLElement
): Promise<boolean> => {
  // Typed as always there, and undefined on a page the browser does not call secure.
  const clipboard: Clipboard | undefined = navigator.clipboard;
  if (clipboard === undefined) {
    return copyByCommand(text, beside);
  }
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return copyByCommand(text, beside);
  }
};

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
  const copy = async (beside: HTMLElement) => {
    const copied = await copyText(value, beside);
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
        onClick={(event) => {
          void copy(event.currentTarget);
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
