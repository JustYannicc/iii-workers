// The column a page's content scrolls in, put directly inside iii's `PageMain`. The console's
// `PageMain` fills the pane below the header and clips what overflows it (`overflow: hidden`, in
// ade 1.14 and 1.16 alike), so content taller than the pane needs a scroller of its own between
// them: this one fills `PageMain` and scrolls vertically, so the last row is reachable by wheel,
// keyboard and touch, and a scroll that reaches its end does not carry on into the console behind.
//
// It takes keys without a click: a named region in the tab order (a scrollable region must be
// reachable by keyboard, WCAG 2.1.1; `oxlint.config.ts` names this file as the one exception to
// jsx-a11y's rules against a tab stop and a focus handler on an element with no interactive role).
// Each time its pane becomes the one shown (`paneInView`: half of it in view after its ancestors'
// clipping, which a pane in a hidden tab, scrolled off a phone's screen or not yet laid out is
// not), it takes focus, unless someone holds it: another page's column, a field, an editor or a
// frame; a dialog or an open menu it waits out, as the console's search, which hands focus to
// the pane it opened a page in as it closes. Focus that falls to the document while its pane is
// shown (a dialog closed without handing it on) goes back to the column that had it last. Page
// Down, Space, the arrows, Home and End then scroll it at once, where they would otherwise reach
// the console's pane, which does not scroll.
import { useEffect, useRef } from "react";
import type { CSSProperties, FocusEvent, ReactNode } from "react";

import { PANE_CHECK_MS, paneInView } from "./pane.ts";

const SCROLLS: CSSProperties = {
  display: "block",
  flex: "1 1 0%",
  minHeight: 0,
  minWidth: 0,
  overflowX: "hidden",
  overflowY: "auto",
  overscrollBehavior: "contain",
};

/**
 * The ring, the console's focus stroke (iii's design lint: "use --color-rule-focus"), drawn by a
 * sheet so it follows `:focus-visible` through every change, a click and then a key included,
 * where a style set as focus arrives cannot; inside the column, which fills the pane to its edges.
 */
const RING_RULES = `[data-iii-ui] [data-page-scroll]:focus-visible { outline: 2px solid var(--color-rule-focus); outline-offset: -2px; }
[data-iii-ui] [data-page-scroll]:focus:not(:focus-visible) { outline: none; }`;

const ringed = new WeakSet<Document>();

/** Gives the document the ring's sheet, once. */
const ringIn = (document: Document) => {
  if (ringed.has(document)) {
    return;
  }
  ringed.add(document);
  const view = document.defaultView;
  if (view !== null && "adoptedStyleSheets" in document) {
    const sheet = new view.CSSStyleSheet();
    sheet.replaceSync(RING_RULES);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return;
  }
  const style = document.createElement("style");
  style.textContent = RING_RULES;
  document.head.append(style);
};

/**
 * What holds focus for a moment, over the page: a dialog or sheet, an open menu, a list being
 * picked from. The column waits for it to let go (the console's search, say, hands focus to the
 * pane it opened a page in as it closes).
 */
const OVERLAY =
  "dialog[open], [role='dialog'], [role='alertdialog'], [aria-modal='true'], [role='menu'], [role='listbox'], [role='combobox'], [aria-expanded='true']";

/** What holds focus on purpose, for good: a field, an editor, a frame, another page's column. */
const FIELD = "input, textarea, select, iframe, [data-page-scroll]";

// The column that last had focus, of any page: a pane shown again defers to it.
let lastColumn: WeakRef<HTMLElement> | undefined;

/**
 * Whether the column may take focus now, its pane just shown: `"free"` when focus is on the
 * document or on the console outside every page (its pane's own frame included), `"wait"` while
 * an overlay holds it, `"held"` when someone holds it for good. When its pane is shown again rather
 * than for the first time, another page's column that had focus last and is also shown keeps it.
 */
const focusNow = (
  column: HTMLElement,
  again: boolean
): "free" | "wait" | "held" => {
  const active = column.ownerDocument.activeElement;
  if (active !== null && active !== column.ownerDocument.body) {
    if (active.closest(OVERLAY) !== null) {
      return "wait";
    }
    const page = column.closest("[data-iii-ui]") ?? column;
    if (
      page.contains(active) ||
      active.closest(FIELD) !== null ||
      // Focus inside a shadow root or a frame shows as its host.
      active.shadowRoot !== null ||
      (active instanceof HTMLElement && active.isContentEditable)
    ) {
      return "held";
    }
  }
  const last = lastColumn?.deref();
  return again && last !== undefined && last !== column && paneInView(last)
    ? "held"
    : "free";
};

/**
 * Watches whether the column's pane is the one shown, and takes focus each time it becomes so and
 * focus is free; a focus the browser refused (an element not yet shown to it) is tried again on
 * the next look. Looks every PANE_CHECK_MS, and at once when the column comes into or out of view.
 */
const takeKeysWhenShown = (column: HTMLElement) => {
  let shown = false;
  let shownBefore = false;
  let pending = false;
  const look = () => {
    const now = paneInView(column);
    if (now && !shown) {
      pending = true;
    }
    if (!now) {
      if (shown) {
        shownBefore = true;
      }
      pending = false;
    }
    shown = now;
    if (!pending) {
      // Focus that fell to the document (a dialog closed without handing it on) goes back to
      // the column that had it last, while its pane is shown, so the keys are never left dead.
      const fell =
        shown &&
        column.ownerDocument.activeElement === column.ownerDocument.body &&
        lastColumn?.deref() === column;
      if (fell) {
        column.focus({ preventScroll: true });
      }
      return;
    }
    const focus = focusNow(column, shownBefore);
    if (focus !== "free") {
      // Held for good ends this showing's try; an overlay is waited out.
      pending = focus === "wait";
      return;
    }
    column.focus({ preventScroll: true });
    // Done only once the browser took it.
    pending = column.ownerDocument.activeElement !== column;
  };
  look();
  const timer = setInterval(look, PANE_CHECK_MS);
  const seen =
    typeof IntersectionObserver === "undefined"
      ? undefined
      : new IntersectionObserver(look, { threshold: [0, 0.5, 1] });
  seen?.observe(column);
  return () => {
    clearInterval(timer);
    seen?.disconnect();
  };
};

/** Remembers the column that had focus last, for a pane shown again to defer to. */
const noteFocus = (event: FocusEvent<HTMLElement>) => {
  if (event.target === event.currentTarget) {
    lastColumn = new WeakRef(event.currentTarget);
  }
};

export const PageScroll = ({
  children,
  label,
}: {
  readonly children: ReactNode;
  /** The region's name for a screen reader: the page's title, as its header shows it. */
  readonly label: string;
}) => {
  const column = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = column.current;
    if (element === null) {
      return;
    }
    ringIn(element.ownerDocument);
    return takeKeysWhenShown(element);
  }, []);
  // A section with a name is a region landmark.
  return (
    <section
      aria-label={label}
      data-page-scroll=""
      onFocus={noteFocus}
      ref={column}
      style={SCROLLS}
      tabIndex={0}
    >
      {children}
    </section>
  );
};
