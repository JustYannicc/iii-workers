// Whether the page's pane is on screen. The console hides a pane whose workspace tab is not the
// active one without unmounting the page, and the tab's document stays visible, so no
// visibilitychange fires; the page's sheets are drawn in a portal outside the pane, so they would
// stay open with whatever was pasted in them. The page watches its own root instead, and a sheet
// that takes a secret closes when the root leaves the screen (sheets.tsx).
import { createContext, useEffect, useRef, useState } from "react";

/** Whether the page's pane is shown: true until the page's root is seen to leave the screen. */
export const PaneVisible = createContext(true);

/** The ref to put on the page's root, and whether that root is on screen now. */
export const usePaneVisible = () => {
  const rootRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const root = rootRef.current;
    if (root === null || !("IntersectionObserver" in globalThis)) {
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      const latest = entries.at(-1);
      if (latest !== undefined) {
        setVisible(latest.isIntersecting);
      }
    });
    observer.observe(root);
    return () => {
      observer.disconnect();
    };
  }, []);
  return { rootRef, visible };
};
