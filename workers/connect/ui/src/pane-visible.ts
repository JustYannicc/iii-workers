// Whether the page's pane is on screen. The console keeps a pane's inactive tabs mounted and hides
// them (visibility: hidden, and display: none elsewhere), and the tab's document stays visible, so
// no visibilitychange fires; the page's sheets are drawn in a portal outside the pane, so they
// would stay open with whatever was pasted in them. Nothing tells the page its pane was hidden, so
// a form that holds a secret asks, while it is open, whether the page's root is still shown. An IntersectionObserver would not do: it ignores visibility.
import { createContext, useMemo, useRef } from "react";

import { IDLE_BLANK_MS } from "./secret-field.ts";

/** How often an open sheet holding a secret checks that the page's pane is still shown. */
export const PANE_CHECK_MS = 250;

/**
 * How long a pasted secret may sit with nothing typed where the page cannot tell whether its pane
 * is shown: a few seconds, rather than taking the pane to be on screen.
 */
export const UNSEEN_PANE_IDLE_MS = 5000;

/** The page's pane, as a sheet holding a secret asks about it. */
export interface Pane {
  /** Whether the page's root is in the document and shown, its visibility included. */
  readonly shown: () => boolean;
  /** Whether this browser lets the page tell at all; where it cannot, `shown` says true. */
  readonly canTell: boolean;
}

/** How long a pasted secret may sit unsent: shorter where the page cannot tell its pane is shown. */
export const idleFor = (pane: Pane): number =>
  pane.canTell ? IDLE_BLANK_MS : UNSEEN_PANE_IDLE_MS;

/** Outside a page that says otherwise, a pane is taken as shown. */
export const PaneContext = createContext<Pane>({
  canTell: true,
  shown: () => true,
});

/**
 * Whether `root` is shown by its styles and its ancestors': none of them `display: none`, and its
 * own visibility (which it inherits) not hidden. For a browser without `checkVisibility`.
 */
export const shownByStyle = (root: Element): boolean => {
  const { visibility } = getComputedStyle(root);
  if (visibility === "hidden" || visibility === "collapse") {
    return false;
  }
  for (let at: Element | null = root; at !== null; at = at.parentElement) {
    if (getComputedStyle(at).display === "none") {
      return false;
    }
  }
  return true;
};

/** Whether `root` is in the document and shown: `checkVisibility` where there is one, else its styles. */
export const paneShown = (root: Element): boolean => {
  if (!root.isConnected) {
    return false;
  }
  return "checkVisibility" in root
    ? root.checkVisibility({ visibilityProperty: true })
    : shownByStyle(root);
};

/** Whether this browser can tell whether an element is shown at all. */
const canTell = (): boolean =>
  "getComputedStyle" in globalThis ||
  ("Element" in globalThis && "checkVisibility" in Element.prototype);

/** The ref to put on the page's root, and the pane its sheets ask about. */
export const usePane = () => {
  const rootRef = useRef<HTMLDivElement>(null);
  const pane = useMemo<Pane>(() => {
    const tells = canTell();
    return {
      canTell: tells,
      shown: () => {
        const root = rootRef.current;
        return root === null || !tells || paneShown(root);
      },
    };
  }, []);
  return { pane, rootRef };
};
