// What runs in the page: the portal root Base UI's popups go to, the selector store that stands in
// for use-sync-external-store, and a read's state as a block's.
import assert from "node:assert/strict";

import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { parseHTML } from "linkedom";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { test } from "vitest";

import { portalRoot } from "../src/portal.ts";
import { Blocks } from "../src/react.tsx";
import { blockState } from "../src/state.ts";
import {
  memoized,
  useSyncExternalStore,
  useSyncExternalStoreWithSelector,
} from "../src/sync-external-store.ts";

/** A store that never changes: subscribing hands back an unsubscribe with nothing to undo. */
const unsubscribed = () => () => null;

/** A failure in words, as a page writes it. */
const message = () => "The service did not answer.";

test("a page's popups go to an element of the kit inside a root with the page's scope on body, one per page", () => {
  const { document } = parseHTML("<html><body><main></main></body></html>");
  const greeter = portalRoot("greeter", document);
  assert.equal(greeter.dataset.consoleBlocks, "");
  assert.equal(greeter.parentElement?.parentElement, document.body);
  assert.equal(greeter.parentElement?.dataset.iiiUi, "greeter");
  assert.equal(portalRoot("greeter", document), greeter);
  const other = portalRoot("sample-service", document);
  assert.notEqual(other, greeter);
  assert.equal(other.parentElement?.dataset.iiiUi, "sample-service");
  assert.equal(document.body.children.length, 3);
  // A root whose inner element has gone gets it back, and stays the one root.
  greeter.remove();
  const again = portalRoot("greeter", document);
  assert.equal(again.parentElement?.dataset.iiiUi, "greeter");
  assert.equal(document.body.children.length, 3);
});

test("Blocks marks where the kit's rules reach and draws nothing of its own", () => {
  assert.equal(
    renderToString(createElement(Blocks, null, "a block")),
    '<div data-console-blocks="" style="display:contents">a block</div>'
  );
});

test("the selector store renders the selection of the snapshot", () => {
  const snapshot = { count: 3 };
  const Count = () =>
    createElement(
      "span",
      null,
      String(
        useSyncExternalStoreWithSelector(
          unsubscribed,
          () => snapshot,
          () => snapshot,
          (state: { count: number }) => state.count
        )
      )
    );
  assert.equal(renderToString(createElement(Count)), "<span>3</span>");
});

test("a selection equal to the last keeps its identity, and the same snapshot is not selected again", () => {
  let selected = 0;
  const select = memoized<{ ids: readonly number[] }, readonly number[]>(
    { last: undefined },
    (state) => {
      selected += 1;
      return [...state.ids];
    },
    (a, b) => a.length === b.length && a.every((id, index) => id === b[index])
  );
  const first = { ids: [1, 2] };
  const one = select(first);
  assert.equal(select(first), one);
  assert.equal(selected, 1);
  assert.equal(select({ ids: [1, 2] }), one);
  assert.notEqual(select({ ids: [1, 2, 3] }), one);
  // The last rendered selection is kept across a new memo when it is equal.
  const kept = memoized<{ ids: readonly number[] }, readonly number[]>(
    { last: { value: one } },
    (state) => [...state.ids],
    (a, b) => a.length === b.length
  );
  assert.equal(kept({ ids: [7, 8] }), one);
});

test("a read's state is a block's: loading, then the failure in words, then nothing", () => {
  assert.deepEqual(blockState(AsyncResult.initial(true), message), {
    status: "loading",
  });
  assert.deepEqual(blockState(AsyncResult.fail("down"), message), {
    errorMessage: "The service did not answer.",
    status: "error",
  });
  assert.deepEqual(blockState(AsyncResult.success([1]), message), {});
  assert.deepEqual(
    blockState(
      AsyncResult.fail("down", {
        previousSuccess: Option.some(AsyncResult.success([1])),
      }),
      message
    ),
    {}
  );
});

test("a library that imports use-sync-external-store whole gets both hooks", async () => {
  const { default: whole } = await import("../src/sync-external-store.ts");
  assert.deepEqual(whole, {
    useSyncExternalStore,
    useSyncExternalStoreWithSelector,
  });
});
