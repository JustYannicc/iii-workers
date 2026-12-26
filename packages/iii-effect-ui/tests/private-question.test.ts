// @vitest-environment happy-dom
// A question a page draws itself follows the console's broadcast mode while it is open, and takes no
// yes that was meant for the text before.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { usePrivateQuestion } from "../src/react.tsx";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const broadcast = async (live: boolean) => {
  await act(async () => {
    document.documentElement.toggleAttribute("data-broadcast", live);
    await setImmediate();
  });
};

const ask = () => {
  vi.useFakeTimers({
    toFake: ["performance", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  const agreed: string[] = [];
  const Question = () => {
    const { live, wasRead } = usePrivateQuestion();
    const text = live ? "Remove Account 1?" : "Remove ana@example.com?";
    return createElement(
      "button",
      {
        onClick: () => {
          if (wasRead()) {
            agreed.push(text);
          }
        },
      },
      text
    );
  };
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() => {
    root.render(createElement(Question));
  });
  onTestFinished(async () => {
    act(() => {
      root.unmount();
    });
    box.remove();
    vi.useRealTimers();
    await broadcast(false);
  });
  const button = () => {
    const found = box.querySelector("button");
    assert.ok(found);
    return found;
  };
  return {
    agreed,
    hold: () => {
      button().dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true })
      );
    },
    press: () => {
      act(() => {
        button().click();
      });
    },
    text: () => button().textContent,
  };
};

const later = (milliseconds: number) => {
  act(() => {
    vi.advanceTimersByTime(milliseconds);
  });
};

test("the first text takes a yes at once", () => {
  const { agreed, press } = ask();
  press();
  assert.deepEqual(agreed, ["Remove ana@example.com?"]);
});

test("a yes counts once the text that took its place was there to read", async () => {
  const { agreed, press, text } = ask();
  await broadcast(true);
  assert.equal(text(), "Remove Account 1?");
  press();
  later(900);
  press();
  assert.deepEqual(agreed, []);
  later(1200);
  press();
  assert.deepEqual(agreed, ["Remove Account 1?"]);
});

test("a press that began before the text changed is no yes, however long it lasts", async () => {
  const { agreed, hold, press } = ask();
  hold();
  await broadcast(true);
  later(5000);
  press();
  assert.deepEqual(agreed, []);
  hold();
  press();
  assert.deepEqual(agreed, ["Remove Account 1?"]);
});
