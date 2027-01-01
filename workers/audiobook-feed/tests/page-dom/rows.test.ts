// @vitest-environment happy-dom
// A book's row and the question it asks, drawn with React over an in-memory console: an address is
// replaced or closed only after the person said so, and is shown until they put it away.
import assert from "node:assert/strict";

import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import { ConsolePage, useAtomValue } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { configChangeId } from "iii-effect/client";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import {
  listBooks,
  mintToken,
  removeBook,
  revokeToken,
} from "../../src/contracts.ts";
import { AddressQuestion } from "../../ui/src/address-panel.tsx";
import { BookRow } from "../../ui/src/book-row.tsx";
import { books, said } from "../../ui/src/state.ts";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const HARBOUR = { asin: "B0EXAMPLE1", title: "The Quiet Harbour" };
const ORCHARD = { asin: "B0EXAMPLE2", title: "The Glass Orchard" };
const addressOf = (asin: string, token: string) =>
  `https://localhost:8443/audiobooks/books/${asin}/feed?key=${token}`;

/** The rows as the page lists them. */
const Rows = () => {
  const result = useAtomValue(books);
  return AsyncResult.isSuccess(result)
    ? createElement(
        "ul",
        null,
        result.value.books.map((book) =>
          createElement(BookRow, {
            book,
            canOpen: result.value.reach !== "nowhere",
            key: book.asin,
          })
        )
      )
    : null;
};

/** What the page's live region reads out. */
const Said = () =>
  createElement("output", { id: "said" }, useAtomValue(said)?.text);

/** The button of that name, a screen reader's, if it can be pressed. */
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (each) =>
      (each.getAttribute("aria-label") ?? each.textContent) === name &&
      !each.disabled &&
      each.getAttribute("aria-disabled") !== "true"
  );

const COPY = `Copy an address for ${HARBOUR.title}`;
const REPLACE = `Replace the address of ${HARBOUR.title}`;
const CLOSE = `Close the address of ${HARBOUR.title}`;
const DONE = `Done with the address of ${HARBOUR.title}`;

/** What has the focus, by its name. */
const focused = () => document.activeElement?.getAttribute("aria-label");

const waitFor = async (check: () => void) => {
  await act(async () => {
    await vi.waitFor(check);
  });
};

const draw = (open: readonly string[] = []) => {
  const tokens = new Map(open.map((asin) => [asin, "t0"]));
  const out = new Set<string>();
  let isPublic = false;
  const input = Schema.decodeUnknownSync(mintToken.input);
  let made = 0;
  const console = fakeConsole((id, payload) => {
    if (id === listBooks.id) {
      return {
        books: [HARBOUR, ORCHARD].map((book) => {
          const token_id = tokens.get(book.asin);
          const status = out.has(book.asin) ? "skipped" : "ready";
          return token_id === undefined
            ? { ...book, has_token: false, status }
            : { ...book, has_token: true, status, token_id };
        }),
        library_feed: "https://localhost:8443/audiobooks/feed",
        library_token: { has_token: false },
        next_cursor: null,
        reach: isPublic ? "nowhere" : "private_network",
        total: 2,
      };
    }
    const { asin: feed = "library" } = input(payload);
    if (id === revokeToken.id) {
      return { feed, revoked: tokens.delete(feed) };
    }
    assert.equal(id, mintToken.id);
    made += 1;
    const token = `t${made}`;
    tokens.set(feed, token);
    const address = `https://localhost:8443/audiobooks/books/${feed}/feed`;
    const with_token = addressOf(feed, token);
    return { address, feed, token, token_id: token, with_token };
  });
  const { iii } = console;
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
          createElement(Said, { key: "said" }),
        ],
        host: { iii },
      })
    );
  });
  return {
    /** Sets a private address that is a public one, so that no feed opens. */
    turnOff: async () => {
      isPublic = true;
      await act(async () => {
        await console.fire(configChangeId("audiobook-feed"));
      });
    },
    /** Takes a book out of the feeds somewhere else than on this page. */
    takeOut: async (asin: string) => {
      out.add(asin);
      await act(async () => {
        await console.fire(removeBook.id);
      });
    },
    /** Puts it in again; the page sees it with whatever it reads next. */
    putBack: (asin: string) => {
      out.delete(asin);
    },
    /** Closes an address somewhere else than on this page. */
    closeElsewhere: async (asin: string) => {
      tokens.delete(asin);
      await act(async () => {
        await console.fire(revokeToken.id);
      });
    },
    press: async (name: string) => {
      await waitFor(() => {
        assert.ok(button(name), `no button ${name}`);
      });
      const found = button(name);
      await act(async () => {
        found?.focus();
        found?.click();
        await Promise.resolve();
      });
    },
    /** The addresses on the page, from the first book to the last. */
    shown: () =>
      [...container.querySelectorAll("input")].map(({ value }) => value),
    text: () => container.textContent,
    tokens,
    waitFor,
  };
};

/** Browsers know the clipboard's permission; TypeScript's list of them leaves it out. */
const isPermission = (name: string): name is PermissionName =>
  name === "clipboard-write";

/** Has the browser refuse the page's copies, as a person can in its settings. */
const refuseCopies = async () => {
  const name = "clipboard-write";
  assert.ok(isPermission(name));
  const status = await navigator.permissions.query({ name });
  const { state } = status;
  Object.assign(status, { state: "denied" });
  return () => {
    Object.assign(status, { state });
  };
};

test("a second book's address leaves the first one's on the page, each until it is put away", async () => {
  const at = draw();
  await at.press(COPY);
  const first = addressOf(HARBOUR.asin, "t1");
  await at.waitFor(() => {
    assert.match(at.text(), /Address copied/u);
    assert.deepEqual(at.shown(), [first]);
  });
  assert.equal(await navigator.clipboard.readText(), first);
  await at.press(`Copy an address for ${ORCHARD.title}`);
  const second = addressOf(ORCHARD.asin, "t2");
  await at.waitFor(() => {
    assert.deepEqual(at.shown(), [first, second]);
  });
  assert.equal(await navigator.clipboard.readText(), second);
  assert.match(at.text(), /You copied another address after this one/u);
  await at.waitFor(() => {
    assert.equal(
      document.querySelector("#said")?.textContent,
      `Address of ${ORCHARD.title} copied.`
    );
  });
  await at.press(DONE);
  assert.deepEqual(at.shown(), [second]);
  assert.equal(focused(), REPLACE);
});

test("an address the browser did not copy stays to be copied by hand while another is made", async () => {
  const at = draw();
  const allow = await refuseCopies();
  onTestFinished(allow);
  await at.press(COPY);
  await at.waitFor(() => {
    assert.match(at.text(), /your browser didn’t copy it/u);
  });
  allow();
  await at.press(`Copy an address for ${ORCHARD.title}`);
  await at.waitFor(() => {
    assert.match(at.text(), /Address copied/u);
  });
  assert.match(at.text(), /your browser didn’t copy it/u);
  assert.deepEqual(at.shown(), [
    addressOf(HARBOUR.asin, "t1"),
    addressOf(ORCHARD.asin, "t2"),
  ]);
});

test("an address is replaced only after the question is answered", async () => {
  const at = draw([HARBOUR.asin]);
  await at.press(REPLACE);
  assert.match(document.body.textContent, /new one replaces it/u);
  await at.press("Cancel");
  await at.waitFor(() => {
    assert.equal(button("Replace and copy"), undefined);
  });
  assert.equal(at.tokens.get(HARBOUR.asin), "t0");
  await at.press(REPLACE);
  await at.press("Replace and copy");
  await at.waitFor(() => {
    assert.deepEqual(at.shown(), [addressOf(HARBOUR.asin, "t1")]);
    assert.equal(button("Replace and copy"), undefined);
  });
});

test("an address is closed only after the question is answered; focus goes to the book's button", async () => {
  const at = draw();
  await at.press(COPY);
  await at.press(CLOSE);
  assert.equal(at.tokens.get(HARBOUR.asin), "t1");
  await at.press("Close address");
  await at.waitFor(() => {
    assert.equal(at.tokens.has(HARBOUR.asin), false);
    assert.deepEqual(at.shown(), []);
    assert.ok(button(COPY));
    assert.equal(focused(), COPY);
  });
});

test("an earlier address copied again is the copied one, and the other says so", async () => {
  const at = draw();
  await at.press(COPY);
  await at.press(`Copy an address for ${ORCHARD.title}`);
  await at.waitFor(() => {
    assert.match(at.text(), /The Quiet Harbour.*You copied another.*Glass/su);
  });
  await at.press("Copy the address again");
  await at.waitFor(() => {
    assert.match(at.text(), /The Glass Orchard.*You copied another/su);
  });
  assert.equal(
    await navigator.clipboard.readText(),
    addressOf(HARBOUR.asin, "t1")
  );
  assert.match(at.text(), /The Quiet Harbour.*Address copied.*Glass/su);
});

test("a book taken out hides its address, which is back with the book", async () => {
  const at = draw();
  await at.press(COPY);
  const address = addressOf(HARBOUR.asin, "t1");
  await at.waitFor(() => {
    assert.deepEqual(at.shown(), [address]);
  });
  await at.takeOut(HARBOUR.asin);
  await at.waitFor(() => {
    assert.match(at.text(), /Taken out/u);
    assert.deepEqual(at.shown(), []);
  });
  at.putBack(HARBOUR.asin);
  await at.press(`Copy an address for ${ORCHARD.title}`);
  await at.waitFor(() => {
    assert.deepEqual(at.shown(), [address, addressOf(ORCHARD.asin, "t2")]);
  });
});

test("Cancel gives focus back to the button pressed, or to the book's when that one is gone", async () => {
  const at = draw([HARBOUR.asin]);
  await at.press(CLOSE);
  await at.press("Cancel");
  await at.waitFor(() => {
    assert.equal(focused(), CLOSE);
  });
  await at.press(CLOSE);
  await at.closeElsewhere(HARBOUR.asin);
  await at.press("Cancel");
  await at.waitFor(() => {
    assert.equal(focused(), COPY);
  });
});

test("while no feed opens at all, no address is offered to be copied", async () => {
  const at = draw();
  await at.press(COPY);
  await at.waitFor(() => {
    assert.equal(at.shown().length, 1);
  });
  await at.turnOff();
  await at.waitFor(() => {
    assert.deepEqual(at.shown(), []);
  });
});
