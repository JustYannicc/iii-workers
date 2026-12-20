// @vitest-environment happy-dom
// PageScroll in a column shaped like iii's PageMain (a flex column that clips what overflows it):
// the content scrolls inside PageScroll, and the column takes keys without a click. It takes focus
// each time its pane becomes the one shown, which means half of it in view after its ancestors'
// clipping (a pane in a hidden tab, scrolled off a phone's screen or not laid out yet is not), and
// only while nobody else holds focus: another page's column, a field, an editor, a frame, a
// dialog, an open menu. happy-dom lays nothing out, so each test places the boxes it needs.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { PANE_CHECK_MS } from "../src/pane.ts";
import { PageScroll } from "../src/react.tsx";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** No length at all, as a browser writes it (`0`, `0px`). */
const ZERO = /^0(?:px)?$/u;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The window happy-dom reports: 1024 by 768. */
const FULL: Box = { height: 768, left: 0, top: 0, width: 1024 };
const NOWHERE: Box = { height: 0, left: 0, top: 0, width: 0 };
const LEFT_HALF: Box = { height: 768, left: 0, top: 0, width: 512 };
const RIGHT_HALF: Box = { height: 768, left: 512, top: 0, width: 512 };

/** Puts `element` at `box`, as a browser's layout would. */
const place = (element: Element, box: Box) => {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () =>
      DOMRect.fromRect({
        height: box.height,
        width: box.width,
        x: box.left,
        y: box.top,
      }),
  });
};

/** Each look the column takes at its pane, a PANE_CHECK_MS apart. */
const look = () => {
  act(() => {
    vi.advanceTimersByTime(PANE_CHECK_MS);
  });
};

/** What a failure says an element is: its name, else its tag (an element itself is not printed: node's inspection walks happy-dom's whole window). */
const named = (element: Element | null) =>
  element === null
    ? "nothing"
    : (element.getAttribute("aria-label") ?? element.tagName.toLowerCase());

/** That `expected` holds focus. */
const focusIs = (expected: Element, what = "focus") => {
  const active = document.activeElement;
  assert.ok(
    active === expected,
    `${what}: on ${named(active)}, expected on ${named(expected)}`
  );
};

/** Nothing holds focus: the document's body has it, as after a click on empty space. */
const unfocus = () => {
  const active = document.activeElement;
  if (active instanceof HTMLElement) {
    active.blur();
  }
  focusIs(document.body);
};

/** Fake timers for the column's looks, and focus free, for one test. */
const start = () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  unfocus();
};

/** An element in the document for one test. */
const attached = <E extends HTMLElement>(element: E): E => {
  document.body.append(element);
  onTestFinished(() => {
    element.remove();
  });
  return element;
};

/**
 * A page as the console mounts it, at `box` and in `into` (a tab, a frame; the document's body
 * when none): its scope, PageMain (a clipping column) and PageScroll holding `rows`. The pane is
 * placed as React draws it, so its first look sees it laid out where it is mounted, and `where`
 * moves it later, as the console does.
 */
const page = (
  name: string,
  box: Box,
  {
    into,
    rows = createElement("button", null, `${name} first`),
  }: {
    readonly into?: HTMLElement;
    readonly rows?: ReactNode;
  } = {}
) => {
  const scope = document.createElement("div");
  (into ?? document.body).append(scope);
  onTestFinished(() => {
    scope.remove();
  });
  scope.dataset.iiiUi = name;
  const root = createRoot(scope);
  const draw = (next: ReactNode) => {
    act(() => {
      root.render(
        createElement(
          "main",
          {
            ref: (main: HTMLElement | null) => {
              if (main !== null) {
                place(main, box);
              }
            },
            style: {
              display: "flex",
              flexDirection: "column",
              overflowX: "hidden",
              overflowY: "hidden",
            },
          },
          createElement(PageScroll, { children: next, label: name })
        )
      );
    });
  };
  // The column is placed before its effect looks: a ref on its first row runs in between.
  const placeColumn = (first: HTMLElement | null) => {
    const column = first?.closest("[data-page-scroll]");
    if (column instanceof HTMLElement && !("placed" in column.dataset)) {
      column.dataset.placed = "";
      place(column, box);
    }
  };
  draw(createElement("div", { ref: placeColumn }, rows));
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  const column = scope.querySelector("[data-page-scroll]");
  const main = scope.querySelector("main");
  assert.ok(column instanceof HTMLElement && main !== null);
  const where = (next: Box) => {
    place(column, next);
    place(main, next);
  };
  return {
    column,
    draw: (next: ReactNode) => {
      draw(createElement("div", { ref: placeColumn }, next));
    },
    scope,
    where,
  };
};

test("PageScroll is the column that fills PageMain and scrolls, so nothing past the pane is clipped", () => {
  start();
  const { column } = page("Greeter", FULL);
  const style = getComputedStyle(column);
  // It may shrink to PageMain's height (a flex item's min-height is its content's otherwise)…
  assert.match(style.minHeight, ZERO);
  assert.equal(column.style.flex, "1 1 0%");
  // …and scrolls what does not fit, keeping a scroll at its end out of the console behind.
  assert.equal(style.overflowY, "auto");
  assert.equal(column.style.overscrollBehavior, "contain");
});

test("PageScroll is a region named for the page, in the tab order", () => {
  start();
  const { column } = page("Greeter", FULL);
  assert.equal(column.tagName, "SECTION");
  assert.equal(column.getAttribute("aria-label"), "Greeter");
  assert.equal(column.tabIndex, 0);
});

// The type check, which runs over the tests, holds this: a PageScroll with no label does not compile.
// @ts-expect-error -- `label` is required
const unnamed = createElement(PageScroll, { children: null });

test("the label is required: a page cannot leave its region unnamed", () => {
  assert.equal(unnamed.props.children, null);
});

test("its pane shown and nothing holding focus, it takes focus at once", () => {
  start();
  const { column } = page("Greeter", FULL);
  focusIs(column);
});

test("a pane mounted in a hidden tab takes focus once the tab is shown, not before", () => {
  start();
  const tab = attached(document.createElement("div"));
  tab.style.visibility = "hidden";
  const { column, scope } = page("Greeter", NOWHERE, { into: tab });
  look();
  focusIs(document.body, "not while hidden");
  // Laid out, but its tab still hidden: still not.
  place(column, FULL);
  place(scope.querySelector("main") ?? column, FULL);
  look();
  focusIs(document.body, "not while hidden");
  tab.style.visibility = "visible";
  look();
  focusIs(column);
});

test("a pane not laid out yet waits, and takes focus once it has its size", () => {
  start();
  const { column, where } = page("Greeter", NOWHERE);
  look();
  focusIs(document.body);
  where(FULL);
  look();
  focusIs(column);
});

test("a pane all but off screen, as one beside the shown one on a phone, takes nothing until swiped in", () => {
  start();
  // 99% past the window's right edge.
  const { column, where } = page("Greeter", { ...FULL, left: 1014 });
  look();
  focusIs(document.body);
  where(FULL);
  look();
  focusIs(column);
});

test("a pane clipped away by an ancestor takes nothing", () => {
  start();
  const frame = attached(document.createElement("div"));
  frame.style.overflowX = "hidden";
  frame.style.overflowY = "hidden";
  place(frame, { ...FULL, width: 200 });
  page("Greeter", { ...FULL, left: 300, width: 500 }, { into: frame });
  focusIs(document.body, "at its mount");
  look();
  focusIs(document.body);
});

test("a pane released from inert takes focus then", () => {
  start();
  const holder = attached(document.createElement("div"));
  holder.inert = true;
  const { column } = page("Greeter", FULL, { into: holder });
  look();
  focusIs(document.body);
  holder.inert = false;
  look();
  focusIs(column);
});

test("a pane made inert behind a modal takes focus back once the modal is gone", () => {
  start();
  const holder = attached(document.createElement("div"));
  const { column } = page("Greeter", FULL, { into: holder });
  focusIs(column);
  // A modal opens over the page: the page goes inert, the modal's button holds focus.
  const modal = attached(document.createElement("button"));
  holder.inert = true;
  modal.focus();
  look();
  // It closes and leaves focus on the document.
  modal.remove();
  holder.inert = false;
  unfocus();
  look();
  focusIs(column);
});

test("a page opened from the console's search takes focus once the search closes and hands focus to its pane", () => {
  start();
  // The console's pane, which it focuses when it opens a page there.
  const pane = attached(document.createElement("section"));
  pane.tabIndex = -1;
  const search = attached(document.createElement("div"));
  search.setAttribute("role", "dialog");
  const field = document.createElement("input");
  search.append(field);
  field.focus();
  const { column } = page("Connections", FULL, { into: pane });
  look();
  focusIs(field, "while the search is open");
  search.remove();
  pane.focus();
  look();
  focusIs(column);
});

test("focus a closing dialog leaves on the document goes back to the column that had it", () => {
  start();
  const { column } = page("Connections", FULL);
  focusIs(column);
  // The console opens a dialog of its own, then closes it without handing focus anywhere.
  const dialog = attached(document.createElement("div"));
  dialog.setAttribute("role", "dialog");
  const field = document.createElement("input");
  dialog.append(field);
  field.focus();
  look();
  focusIs(field, "while the dialog is open");
  dialog.remove();
  unfocus();
  look();
  focusIs(column);
});

test("focus fallen to the document goes to the column that had it last, not one beside it", () => {
  start();
  const left = page("Left", LEFT_HALF);
  focusIs(left.column);
  page("Right", RIGHT_HALF);
  look();
  unfocus();
  look();
  focusIs(left.column);
});

test("a focus the browser turned away is tried again on the next look", () => {
  start();
  // As a browser turns away focus on an element it still hides: the page never hears of it, and
  // focus stays on the body.
  let turnedAway = 0;
  const turnAway = (event: Event) => {
    if (turnedAway === 0 && event.target instanceof HTMLElement) {
      turnedAway += 1;
      event.stopPropagation();
      event.target.blur();
    }
  };
  document.addEventListener("focusin", turnAway, true);
  onTestFinished(() => {
    document.removeEventListener("focusin", turnAway, true);
  });
  const { column } = page("Greeter", FULL);
  assert.equal(turnedAway, 1, "its first try was turned away");
  focusIs(document.body, "turned away");
  look();
  focusIs(column);
});

test("with two panes side by side, the one opened second does not take focus from the first", () => {
  start();
  const left = page("Left", LEFT_HALF);
  focusIs(left.column);
  page("Right", RIGHT_HALF);
  look();
  focusIs(left.column);
});

test("two panes shown again after another tab: the one that had focus takes it back", () => {
  start();
  const tab = attached(document.createElement("div"));
  page("Left", LEFT_HALF, { into: tab });
  const right = page("Right", RIGHT_HALF, { into: tab });
  act(() => {
    right.column.focus();
  });
  // The console shows another tab: both are hidden, and focus falls back to the document.
  tab.style.visibility = "hidden";
  unfocus();
  look();
  tab.style.visibility = "visible";
  look();
  focusIs(right.column);
});

test("it takes focus once per showing: focus moved elsewhere in the console stays put", () => {
  start();
  const chrome = attached(document.createElement("button"));
  const { column, draw } = page("Greeter", FULL);
  focusIs(column);
  chrome.focus();
  look();
  draw(createElement("p", null, "refreshed"));
  look();
  focusIs(chrome);
});

test("a field in the page keeps focus through a refresh of its data", () => {
  start();
  const { column, draw } = page("Greeter", FULL, {
    rows: createElement("input", { "aria-label": "Name" }),
  });
  focusIs(column);
  const field = column.querySelector("input");
  assert.ok(field);
  field.focus();
  draw(createElement("input", { "aria-label": "Name", defaultValue: "Ada" }));
  look();
  focusIs(field);
});

/** What holds focus outside the page as it opens, each as the console or a person left it. */
const HOLDERS: readonly (readonly [string, () => HTMLElement])[] = [
  ["a text field", () => attached(document.createElement("input"))],
  ["a text area", () => attached(document.createElement("textarea"))],
  ["a select", () => attached(document.createElement("select"))],
  [
    "an editor",
    () => {
      const editor = attached(document.createElement("div"));
      editor.setAttribute("contenteditable", "true");
      return editor;
    },
  ],
  [
    "a plain-text editor",
    () => {
      const editor = attached(document.createElement("div"));
      editor.setAttribute("contenteditable", "plaintext-only");
      return editor;
    },
  ],
  ["a frame", () => attached(document.createElement("iframe"))],
  [
    "a shadow root's field, which shows as its host",
    () => {
      const host = attached(document.createElement("div"));
      host.tabIndex = 0;
      host
        .attachShadow({ mode: "open" })
        .append(document.createElement("input"));
      return host;
    },
  ],
  [
    "a button in an open dialog",
    () => {
      const dialog = attached(document.createElement("dialog"));
      dialog.setAttribute("open", "");
      const button = document.createElement("button");
      dialog.append(button);
      return button;
    },
  ],
  [
    "a menu's trigger, its menu open",
    () => {
      const trigger = attached(document.createElement("button"));
      trigger.setAttribute("aria-haspopup", "menu");
      trigger.setAttribute("aria-expanded", "true");
      return trigger;
    },
  ],
  [
    "an item of a menu",
    () => {
      const menu = attached(document.createElement("div"));
      menu.setAttribute("role", "menu");
      const item = document.createElement("button");
      menu.append(item);
      return item;
    },
  ],
];

for (const [what, make] of HOLDERS) {
  test(`${what} keeps focus as a page opens`, () => {
    start();
    const holder = make();
    if (holder.tabIndex < 0) {
      holder.tabIndex = 0;
    }
    holder.focus();
    focusIs(holder, `${what} has focus`);
    page("Greeter", FULL);
    look();
    focusIs(holder);
  });
}

test("the ring is one sheet for the document, drawn on keyboard focus only", () => {
  start();
  page("Left", LEFT_HALF);
  page("Right", RIGHT_HALF);
  const rings = document.adoptedStyleSheets.filter((sheet) =>
    [...sheet.cssRules].some((rule) =>
      rule.cssText.includes("data-page-scroll")
    )
  );
  assert.equal(rings.length, 1);
  const text = [...(rings[0]?.cssRules ?? [])]
    .map((rule) => rule.cssText)
    .join("\n");
  assert.match(text, /:focus-visible/u);
  assert.match(text, /--color-rule-focus/u);
});
