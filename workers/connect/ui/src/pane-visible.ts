// Whether the page's pane is on screen. The console keeps a pane's inactive tabs mounted and hides
// them (visibility: hidden, and display: none elsewhere), and the tab's document stays visible, so
// no visibilitychange fires; the page's sheets are drawn in a portal outside the pane, so they
// would stay open with whatever was pasted in them. Nothing tells the page its pane was hidden, so
// a sheet that holds a secret asks, while it is open, whether the page's root is still shown
// (sheets.tsx). An IntersectionObserver would not do: it ignores visibility.
import { createContext, useMemo, useRef } from "react";

/** How often an open sheet holding a secret checks that the page's pane is still shown. */
export const PANE_CHECK_MS = 250;

/** The page's pane, as a sheet holding a secret asks about it. */
export interface Pane {
  /** Whether the page's root is in the document and shown, its visibility included. */
  readonly shown: () => boolean;
}

/** Outside a page that says otherwise, a pane is taken as shown. */
export const PaneContext = createContext<Pane>({ shown: () => true });

/** The ref to put on the page's root, and the pane its sheets ask about. */
export const usePane = () => {
  const rootRef = useRef<HTMLDivElement>(null);
  const pane = useMemo<Pane>(
    () => ({
      shown: () => {
        const root = rootRef.current;
        if (root === null) {
          return true;
        }
        if (!root.isConnected) {
          return false;
        }
        // A browser without checkVisibility is taken at its word that the root is connected.
        return (
          !("checkVisibility" in root) ||
          root.checkVisibility({ visibilityProperty: true })
        );
      },
    }),
    []
  );
  return { pane, rootRef };
};
