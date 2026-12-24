// @vitest-environment happy-dom
// A book's row and the question it asks, drawn with React over an in-memory console: an address is
// replaced or closed only after the person said so, and is shown until they put it away.
import assert from "node:assert/strict";

import * as AsyncResult from "effect/reactivity/AsyncResult";
import { ConsolePage, useAtomValue } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { listBooks, mintToken, revokeToken } from "../../src/contracts.ts";
import { AddressQuestion } from "../../ui/src/address-panel.tsx";
import { BookRow } from "../../ui/src/book-row.tsx";
import { books } from "../../ui/src/state.ts";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ASIN = "B0EXAMPLE1";
const ADDRESS = `https://localhost:8443/audiobooks/books/${ASIN}/feed`;

/** The rows as the page lists them. */
const Rows = () => {
  const result = useAtomValue(books);
  return AsyncResult.isSuccess(result)
    ? createElement(
        "ul",
        null,
        result.value.books.map((book) =>
          createElement(BookRow, { book, canOpen: true, key: book.asin })
        )
      )
    : null;
};

/** The button that says `text` and can be pressed. */
const button = (text: string) =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent === text && !each.disabled
  );

const draw = (start: { readonly hasAddress: boolean }) => {
  let { hasAddress } = start;
  const made: string[] = [];
  const closed: string[] = [];
  const { iii } = fakeConsole((id) => {
    if (id === mintToken.id) {
      hasAddress = true;
      const token = `t${made.length + 1}`;
      made.push(token);
      const with_token = `${ADDRESS}?key=${token}`;
      return { address: ADDRESS, feed: ASIN, token, with_token };
    }
    if (id === revokeToken.id) {
      closed.push(ASIN);
      hasAddress = false;
      return { feed: ASIN, revoked: true };
    }
    assert.equal(id, listBooks.id);
    return {
      books: [
        {
          asin: ASIN,
          has_token: hasAddress,
          status: "ready",
          title: "The Quiet Harbour",
        },
      ],
      library_feed: ADDRESS,
      library_has_token: false,
      reach: "private_network",
    };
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
  act(() => {
    root.render(
      createElement(ConsolePage, {
        children: [
          createElement(Rows, { key: "rows" }),
          createElement(AddressQuestion, { key: "question" }),
        ],
        host: { iii },
      })
    );
  });
  return {
    closed,
    made,
    press: async (text: string) => {
      const found = await vi.waitFor(() => {
        const there = button(text);
        assert.ok(there, `no button ${text}`);
        return there;
      });
      await act(async () => {
        found.click();
        await Promise.resolve();
      });
    },
    shown: () => container.querySelector("input")?.value,
    waitFor: async (check: () => void) => {
      await act(async () => {
        await vi.waitFor(check);
      });
    },
  };
};

test("a book without an address gets one in one press, copied and shown until it is put away", async () => {
  const at = draw({ hasAddress: false });
  await at.press("Copy address");
  await at.waitFor(() => {
    assert.equal(at.shown(), `${ADDRESS}?key=t1`);
  });
  assert.equal(await navigator.clipboard.readText(), `${ADDRESS}?key=t1`);
  await at.press("Done");
  assert.equal(at.shown(), undefined);
  assert.deepEqual(at.made, ["t1"]);
});

test("an address is replaced only after the question is answered", async () => {
  const at = draw({ hasAddress: true });
  await at.press("Replace address");
  assert.match(document.body.textContent, /new one replaces it/u);
  assert.deepEqual(at.made, []);
  await at.press("Cancel");
  await at.waitFor(() => {
    assert.equal(button("Replace and copy"), undefined);
  });
  assert.deepEqual(at.made, []);
  await at.press("Replace address");
  await at.press("Replace and copy");
  await at.waitFor(() => {
    assert.equal(at.shown(), `${ADDRESS}?key=t1`);
  });
  assert.equal(button("Replace and copy"), undefined);
});

test("an address is closed only after the question is answered, and goes from the page", async () => {
  const at = draw({ hasAddress: false });
  await at.press("Copy address");
  await at.press("Close address");
  assert.deepEqual(at.closed, []);
  const [, inQuestion] = [...document.querySelectorAll("button")].filter(
    ({ textContent }) => textContent === "Close address"
  );
  assert.ok(inQuestion);
  act(() => {
    inQuestion.click();
  });
  await at.waitFor(() => {
    assert.deepEqual(at.closed, [ASIN]);
    assert.equal(at.shown(), undefined);
    assert.ok(button("Copy address"));
  });
});
