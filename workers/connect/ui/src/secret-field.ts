// A pasted secret's field, kept out of React: a native input nothing controls, its value read
// through a ref and never put in state or props. What sits in it unsent is blanked when the tab is
// hidden or shown again (any change of its visibility), after a while with nothing typed, and when
// the field goes. `cleared` says only whether that happened since it was last typed in, never what
// was there. The kit's and the console's inputs keep their value in React state, so a secret's
// field is never one of theirs.
import { useLayoutEffect, useRef } from "react";

/** How long a pasted secret may sit in its field with nothing typed before it is blanked. */
export const IDLE_BLANK_MS = 120_000;

/**
 * The kit's Input look (console-blocks/ui/input), copied for a native field drawn beside the kit's
 * own: the kit's Input keeps its value in React state, so a secret's field cannot be one.
 */
export const SECRET_INPUT_CLASS =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40";

/** What the field holds, read once: the field is blank when this returns. */
export const takeSecret = (field: HTMLInputElement | null): string => {
  if (field === null) {
    return "";
  }
  const { value } = field;
  field.value = "";
  return value;
};

/** The field's ref, and whether the page blanked something unsent since it was last typed in. */
export const useSecretField = (idleMs: number) => {
  const fieldRef = useRef<HTMLInputElement>(null);
  const clearedRef = useRef(false);
  useLayoutEffect(() => {
    const input = fieldRef.current;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const blank = () => {
      if (takeSecret(input) !== "") {
        clearedRef.current = true;
      }
    };
    const typed = () => {
      clearedRef.current = false;
      clearTimeout(idle);
      idle = setTimeout(blank, idleMs);
    };
    document.addEventListener("visibilitychange", blank);
    input?.addEventListener("input", typed);
    return () => {
      clearTimeout(idle);
      document.removeEventListener("visibilitychange", blank);
      input?.removeEventListener("input", typed);
      blank();
    };
  }, [idleMs]);
  return { clearedRef, fieldRef };
};
