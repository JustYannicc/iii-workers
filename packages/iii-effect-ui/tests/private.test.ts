// @vitest-environment happy-dom
// Private keeps a detail out of the page until somebody asks for it with a pointer, a finger or a
// key, and out of reach altogether in the console's broadcast mode.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { Private } from "../src/react.tsx";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const EMAIL = "ana@example.com";

const draw = (value = EMAIL) => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const show = (next: string) => {
    act(() => {
      root.render(createElement(Private, { value: next, what: "email" }));
    });
  };
  show(value);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    box.remove();
    delete document.documentElement.dataset.broadcast;
  });
  const button = () => {
    const found = box.querySelector("button");
    assert.ok(found);
    return found;
  };
  const point = (type: "over" | "out", pointerType: string) => {
    act(() => {
      const event = new MouseEvent(`pointer${type}`, {
        bubbles: true,
        relatedTarget: document.body,
      });
      Object.defineProperty(event, "pointerType", { value: pointerType });
      button().dispatchEvent(event);
    });
  };
  const press = () => {
    act(() => {
      button().click();
    });
  };
  return { box, button, point, press, show };
};

test("the detail is nowhere in the page until the pointer is on it", () => {
  const { box, button, point } = draw();
  assert.ok(!box.innerHTML.includes(EMAIL));
  assert.equal(button().getAttribute("aria-label"), "Show email");
  point("over", "mouse");
  assert.ok(box.textContent.includes(EMAIL));
  point("out", "mouse");
  assert.ok(!box.innerHTML.includes(EMAIL));
});

test("a tap or a key shows it, and the next one covers it again", () => {
  const { box, button, point, press } = draw();
  point("over", "touch");
  assert.ok(!box.innerHTML.includes(EMAIL));
  press();
  assert.equal(button().getAttribute("aria-label"), `${EMAIL} (email)`);
  press();
  assert.ok(!box.innerHTML.includes(EMAIL));
});

test("another detail in its place starts covered", () => {
  const { box, press, show } = draw();
  press();
  show("bo@example.com");
  assert.ok(!box.innerHTML.includes("example.com"));
});

test("a cover gives away neither the length nor the shape", () => {
  const short = draw("a@example.com").box.innerHTML;
  assert.equal(draw("somebody-else-entirely@example.com").box.innerHTML, short);
});

test("nothing shows it in broadcast mode, and one that was shown is covered", async () => {
  const { box, button, point, press } = draw();
  press();
  await act(async () => {
    document.documentElement.dataset.broadcast = "";
    await Promise.resolve();
  });
  assert.ok(!box.innerHTML.includes(EMAIL));
  point("over", "mouse");
  press();
  assert.ok(!box.innerHTML.includes(EMAIL));
  assert.equal(
    button().getAttribute("aria-label"),
    "email hidden in broadcast mode"
  );
});
