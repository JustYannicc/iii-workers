// @vitest-environment happy-dom
// PageScroll in a column shaped like iii's PageMain (a fixed-height flex column that clips what
// overflows it): the content scrolls inside PageScroll instead of being cut off, a scroll at its
// end does not carry on into the console, and a click on its text gives it focus for Page Down.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { PageScroll } from "../src/react.tsx";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** iii's PageMain as ade 1.14 and 1.16 draw it: `flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden`. */
const PAGE_MAIN = {
  display: "flex",
  flexDirection: "column",
  height: "400px",
  minHeight: 0,
  minWidth: 0,
  overflow: "hidden",
} as const;

/** No length at all, as a browser writes it (`0`, `0px`). */
const ZERO = /^0(?:px)?$/u;

const draw = () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      createElement(
        "main",
        { style: PAGE_MAIN },
        createElement(PageScroll, {
          children: createElement("ul", null, "rows"),
        })
      )
    );
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const scroller = container.querySelector("[data-page-scroll]");
  assert.ok(scroller instanceof HTMLElement, "PageScroll draws its column");
  return scroller;
};

test("PageScroll is the column that fills PageMain and scrolls, so nothing past the pane is clipped", () => {
  const scroller = draw();
  assert.equal(scroller.parentElement?.tagName, "MAIN");
  const style = getComputedStyle(scroller);
  // It may shrink to PageMain's height (a flex item's min-height is its content's otherwise)…
  assert.match(style.minHeight, ZERO);
  assert.equal(scroller.style.flex, "1 1 0%");
  // …and scrolls what does not fit, keeping a scroll at its end out of the console behind.
  assert.equal(style.overflowY, "auto");
  assert.equal(scroller.style.overscrollBehavior, "contain");
});

test("PageScroll takes focus on a click, outside the tab order, so Page Down scrolls it", () => {
  const scroller = draw();
  assert.equal(scroller.tabIndex, -1);
  scroller.focus();
  assert.equal(document.activeElement, scroller);
});
