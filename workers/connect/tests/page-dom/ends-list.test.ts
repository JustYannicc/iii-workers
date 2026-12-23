// @vitest-environment happy-dom
// The list at the top of the page: what it draws, and what its buttons hand back.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { EndsList } from "../../ui/src/ends-list.tsx";
import type { EndsAccount } from "../../ui/src/ends-words.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const stopped = (account: string): EndsAccount => ({
  account,
  how: "sign_in",
  named: true,
  needsPerson: true,
  service: "spotify",
  serviceName: "Spotify",
  title: account,
});

const drawn = (accounts: readonly EndsAccount[]) => {
  const asked: string[] = [];
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    box.remove();
  });
  act(() => {
    root.render(
      createElement(EndsList, {
        accounts,
        onMore: () => {
          asked.push("more");
        },
        onRenew: ({ account, service }) => {
          asked.push(`renew ${service} ${account}`);
        },
        onShow: ({ account, service }) => {
          asked.push(`show ${service} ${account}`);
        },
      })
    );
  });
  const press = (words: string) => {
    const found = [...box.querySelectorAll("button")].find(
      (button) => button.textContent === words
    );
    assert.ok(found, words);
    act(() => {
      found.click();
    });
  };
  return { asked, box, press };
};

test("with nothing to do it draws nothing", () => {
  const { box } = drawn([{ ...stopped("main"), needsPerson: false }]);
  assert.equal(box.innerHTML, "");
});

test("a line hands back its account: the button to renew it, the name to go to its row", () => {
  const { asked, box, press } = drawn([stopped("work")]);
  assert.match(
    box.textContent,
    /Spotify \(work\) needs you to sign in again\./u
  );
  press("Sign in again");
  press("Spotify (work)");
  assert.deepEqual(asked, ["renew spotify work", "show spotify work"]);
});

test("five lines are shown and the rest is counted", () => {
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const { asked, box, press } = drawn(names.map(stopped));
  assert.equal(box.querySelectorAll("li").length, 5);
  press("3 more");
  assert.deepEqual(asked, ["more"]);
});

test("an account its phone keeps has no button", () => {
  const { box } = drawn([
    {
      ...stopped("main"),
      ends: { at: "2099-12-25", latest: false, open_app: true, soon: true },
      how: "link",
      needsPerson: false,
    },
  ]);
  assert.equal(box.querySelectorAll("button").length, 1);
});
