// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { listSiteIcons } from "../../src/contracts.ts";
import type { ServiceKept, NotOwner } from "../../src/contracts.ts";
import { GENERIC } from "../../ui/src/failure-words.ts";
import { DescriptionRemoval, UnservedRow } from "../../ui/src/unserved.tsx";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const notes = {
  id: "notes",
  name: "Notes",
  suite: "notes",
  suite_name: "Notes",
};

type RemovalFailure =
  | Pick<ServiceKept, "_tag" | "said" | "reason">
  | Pick<NotOwner, "_tag" | "service">;

const draw = (failure?: RemovalFailure) => {
  const client = fakeConsole((id) => {
    if (failure !== undefined) {
      throw typedFailure(id, failure);
    }
    return { service: notes.id };
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const asked: string[] = [];
  const told: unknown[] = [];
  let answer = false;
  const render = (rows: (typeof notes)[]) => {
    act(() => {
      root.render(
        createElement(ConsolePage, {
          host: client,
          children: createElement(DescriptionRemoval, {
            confirm: async ({ description, title }) => {
              asked.push(title);
              told.push(description);
              return await Promise.resolve(answer);
            },
            children: rows.map((row) =>
              createElement(UnservedRow, { key: row.id, row })
            ),
          }),
        })
      );
    });
  };
  const click = async (yes: boolean) => {
    answer = yes;
    const button = container.querySelector("button");
    assert.ok(button);
    await act(async () => {
      button.click();
      await Promise.resolve();
    });
  };
  return {
    asked,
    /** What the page asked of connect, but for the icons every logo reads. */
    get calls() {
      return client.calls.filter(
        ({ functionId }) => functionId !== listSiteIcons.id
      );
    },
    click,
    container,
    render,
    told,
  };
};

test("Remove asks once, respects Cancel and reports success after the last row goes", async () => {
  const page = draw();
  page.render([notes]);
  assert.match(
    page.container.textContent,
    /Notes \(notes\) isn't available right now\./u
  );
  assert.equal(page.container.querySelectorAll("button, a, input").length, 1);
  await page.click(false);
  assert.deepEqual(page.calls, []);
  await page.click(true);
  assert.deepEqual(page.asked, [
    "Remove Notes (notes) from the list?",
    "Remove Notes (notes) from the list?",
  ]);
  // Removing deletes what the service handed out, so the question says it.
  assert.match(String(page.told[0]), /credentials .* are taken back/u);
  assert.deepEqual(page.calls, [
    {
      functionId: "connect::services::remove",
      payload: { service: "notes" },
    },
  ]);
  page.render([]);
  assert.equal(
    page.container.textContent,
    "Removed Notes (notes) from the list."
  );
});

test("a kept service says why in the page's words and stays on the list", async () => {
  const page = draw({
    _tag: "ServiceKept",
    reason: "not for display",
    said: { args: { service: "Notes" }, id: "service-owners.kept" },
  });
  page.render([notes]);
  await page.click(true);
  assert.match(
    page.container.textContent,
    /Notes \(notes\) stays on the list: accounts still use it\./u
  );
  assert.doesNotMatch(page.container.textContent, /not for display/u);
  assert.equal(page.container.querySelector("button")?.disabled, false);
});

test("another refusal uses the page's fallback", async () => {
  const page = draw({ _tag: "NotOwner", service: "notes" });
  page.render([notes]);
  await page.click(true);
  assert.equal(
    page.container.querySelector('[role="alert"]')?.textContent,
    GENERIC
  );
});
