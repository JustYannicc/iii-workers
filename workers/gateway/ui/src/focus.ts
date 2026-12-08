// Focus, scrolling and announcements the page shares. Scrolling is smooth only for people who have
// not asked for reduced motion; announcements go through the console's LiveRegion.
import type { LiveAnnouncement } from "@iii-dev/console-ui";
import { useCallback, useState } from "react";

export const scrollBehavior = (): ScrollBehavior =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? "auto"
    : "smooth";

/** Moves focus to an element and brings it into view, gently when motion is welcome. */
export const bringIntoView = (
  element: HTMLElement | null,
  block: ScrollLogicalPosition = "start"
) => {
  if (element === null || !element.isConnected) {
    return false;
  }
  element.focus({ preventScroll: true });
  element.scrollIntoView({ behavior: scrollBehavior(), block });
  return true;
};

export type Announce = (
  text: string,
  urgency?: LiveAnnouncement["urgency"]
) => void;

/** The page's one announcement, for its LiveRegion, and the function that replaces it. */
export const useAnnouncer = () => {
  const [announcement, setAnnouncement] = useState<LiveAnnouncement | null>(
    null
  );
  const announce = useCallback<Announce>((text, urgency = "polite") => {
    setAnnouncement((previous) => ({
      seq: (previous?.seq ?? 0) + 1,
      text,
      urgency,
    }));
  }, []);
  return { announce, announcement };
};
