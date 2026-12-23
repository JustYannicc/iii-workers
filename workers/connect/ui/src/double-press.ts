// The second click of a double press, meant for a line that is gone.
import { useEffect, useMemo, useRef } from "react";

/** How long a double press takes at most. */
const PRESS_MS = 500;

const swallow = (event: Event) => {
  event.preventDefault();
  event.stopPropagation();
};

/**
 * Takes no click for a moment. A press in the list at the top takes its line away and scrolls the
 * page, so the second click of a double press would land on whatever is there by then: the next
 * account's Sign in again, or another service's Connect.
 *
 * The line may go a little after the press: `lineGone` starts the moment anew, but only while the
 * press's own lasts. Later than that no second click is coming, and the next one is meant.
 */
export const useSettledPress = (): {
  readonly lineGone: () => void;
  readonly pressed: () => void;
} => {
  const over = useRef<() => void>(undefined);
  useEffect(
    () => () => {
      over.current?.();
    },
    []
  );
  return useMemo(() => {
    const pressed = () => {
      over.current?.();
      document.addEventListener("click", swallow, true);
      const timer = setTimeout(() => {
        over.current?.();
      }, PRESS_MS);
      over.current = () => {
        clearTimeout(timer);
        document.removeEventListener("click", swallow, true);
        over.current = undefined;
      };
    };
    const lineGone = () => {
      if (over.current !== undefined) {
        pressed();
      }
    };
    return { lineGone, pressed };
  }, []);
};
