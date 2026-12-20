// Whether a page's pane is the one being shown: the one answer to it, for every page. The console
// keeps a pane's inactive tabs mounted and hides them (visibility: hidden, and display: none
// elsewhere), keeps the panes it is not showing beside the shown one on a phone, scrolled out of
// view, and the tab's document stays visible, so no visibilitychange fires. Nothing tells a page
// its pane was hidden or shown, so it asks: a sheet that holds a secret, while it is open, whether
// the page's root is still shown (`paneShown`, connect's sheets), and PageScroll whether its column
// is in view (`paneInView`), to take the keyboard when it is. An IntersectionObserver alone would
// not do: it ignores visibility.
import { createContext, useMemo, useRef } from "react";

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

/** At least this share of an element in view, after its ancestors' clipping, counts as shown. */
export const IN_VIEW_SHARE = 0.5;

interface Box {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

const intersect = (a: Box, b: Box): Box => ({
  bottom: Math.min(a.bottom, b.bottom),
  left: Math.max(a.left, b.left),
  right: Math.min(a.right, b.right),
  top: Math.max(a.top, b.top),
});

const area = (box: Box) =>
  Math.max(0, box.right - box.left) * Math.max(0, box.bottom - box.top);

// One length of an `inset()`, in pixels of the box it cuts from.
const INSET_PART = /^(?<value>-?[\d.]+)(?<unit>px|%)?$/u;
const insetLength = (part: string, of: number): number => {
  const match = INSET_PART.exec(part);
  if (match === null) {
    return 0;
  }
  const value = Number(match.groups?.value);
  return match.groups?.unit === "%" ? (value * of) / 100 : value;
};

/**
 * The part of `box` an element's `clip-path: inset(…)` leaves; any other clip-path shape is taken
 * as leaving the whole box, since none of the console's panes use one.
 */
const INSET = /^inset\((?<lengths>[^)]*)\)/u;
const clipInset = (clip: string, box: Box): Box => {
  const match = INSET.exec(clip.trim());
  if (match === null) {
    return box;
  }
  const parts =
    (match.groups?.lengths ?? "")
      .split(/\s+round\s+/u)[0]
      ?.trim()
      .split(/\s+/u) ?? [];
  const [top = "0", right = top, bottom = top, left = right] = parts;
  const width = box.right - box.left;
  const height = box.bottom - box.top;
  return {
    bottom: box.bottom - insetLength(bottom, height),
    left: box.left + insetLength(left, width),
    right: box.right - insetLength(right, width),
    top: box.top + insetLength(top, height),
  };
};

/**
 * The share (0 to 1) of `element` that is in view: its box cut by the window, by every ancestor
 * that clips what overflows it (overflow other than visible) and by every `clip-path: inset()`;
 * 0 when it or an ancestor is not displayed, hidden, transparent or inert, and when it has no area.
 */
export const shareInView = (element: Element): number => {
  if (!element.isConnected || element.closest("[inert]") !== null) {
    return 0;
  }
  const shown =
    "checkVisibility" in element
      ? element.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        })
      : shownByStyle(element);
  if (!shown) {
    return 0;
  }
  const own = element.getBoundingClientRect();
  const whole = area(own);
  if (whole === 0) {
    return 0;
  }
  const view = element.ownerDocument.defaultView;
  let seen: Box =
    view === null
      ? own
      : intersect(own, {
          bottom: view.innerHeight,
          left: 0,
          right: view.innerWidth,
          top: 0,
        });
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    const style = getComputedStyle(at);
    if (style.opacity === "0") {
      return 0;
    }
    const box = at.getBoundingClientRect();
    if (style.clipPath !== "" && style.clipPath !== "none") {
      seen = intersect(seen, clipInset(style.clipPath, box));
    }
    const clips =
      at !== element &&
      [style.overflowX, style.overflowY].some(
        (overflow) => overflow !== "" && overflow !== "visible"
      );
    if (clips) {
      seen = intersect(seen, box);
    }
  }
  return area(seen) / whole;
};

/** Whether `element` is shown and at least half of it is in view after its ancestors' clipping. */
export const paneInView = (element: Element): boolean =>
  shareInView(element) >= IN_VIEW_SHARE;
