// @vitest-environment happy-dom
// The Everything installed card, as the person sees it: a worker whose service has a row above is
// not listed again, and one that cannot be connected here (as withings, which offers no sign-in)
// says why first and offers nothing to press.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { sample } from "../../ui/fixtures/sample.ts";
import { InstalledView } from "../../ui/src/installed-view.tsx";
import {
  installedOf,
  KEY_IN_ITS_SETTINGS,
  NO_SIGN_IN_HERE,
  rowsAbove,
} from "../../ui/src/installed.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const draw = (extra = false) => {
  const installed = installedOf(
    [
      // Its row is above: the sample lists Todoist.
      { needs: ["account"], worker: "todoist" },
      // As withings declares it, with no service connect lists, and a key of its own beside.
      { needs: [{ key: { setting: "key" } }, "account"], worker: "withings" },
      { needs: [], worker: "reader" },
      ...(extra ? [{ needs: [], worker: "events" }] : []),
    ],
    rowsAbove(sample.services, [])
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(createElement(InstalledView, { installed }));
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return container;
};

test("a worker whose service has a row above is not listed again", () => {
  const items = [...draw().querySelectorAll("li")];
  assert.equal(items.length, 1);
  assert.doesNotMatch(items[0]?.textContent ?? "", /Todoist/u);
});

test("a worker that cannot be connected here says why first and offers nothing to press", () => {
  const container = draw();
  const [item] = container.querySelectorAll("li");
  assert.ok(item, "withings is listed");
  const lines = [...item.querySelectorAll("span")].flatMap((span) =>
    span.textContent === "" ? [] : [span.textContent]
  );
  // Its name, then why, before anything it needs.
  assert.deepEqual(lines.slice(-2), [NO_SIGN_IN_HERE, KEY_IN_ITS_SETTINGS]);
  assert.doesNotMatch(container.textContent, /An account connected here/u);
  assert.equal(container.querySelectorAll("button, a, input").length, 0);
});

test("the card counts installed apps that work without connecting anything", () => {
  assert.match(
    draw().textContent,
    /1 other installed app works without connecting anything\./u
  );
  assert.match(
    draw(true).textContent,
    /2 other installed apps work without connecting anything\./u
  );
});
