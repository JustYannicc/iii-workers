// One store for every open copy of a page. iii's console can show a page in two panes at once, and
// without this each copy keeps its atoms to itself: a sign-in begun in one is unknown to the other,
// which offers to begin it again. A page asks for it with ConsolePage's
// `together`; its copies then share all their atoms, and what a component holds in its own state
// (a form being filled in, a tab, a search) stays each copy's own.
import { scheduleTask } from "@effect/atom-react";
import type { ExtensionIii } from "@iii-dev/console-ui";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { consoleClient } from "./page.ts";
import { pageMemory, visit } from "./remembered.ts";
import type { Memory } from "./remembered.ts";

/** How long a store waits for the next copy once the last one closed, as a page's own store does. */
const CLOSES_AFTER_MS = 500;
/** The longest a store goes on without a copy, whatever `staysWhile` says. */
const STAYS_FOR_MS = 15 * 60 * 1000;

/** What the copies of a page share. Write it as a constant: it stands for the page. */
export interface Together {
  /**
   * While true, the store outlives the last copy, so that the page knows of it when it is opened
   * again: something begun on it that goes on elsewhere. Read from the store's start to its end.
   */
  readonly staysWhile: Atom.Atom<boolean>;
}

export interface PageStore {
  /** A copy is open until the returned function says it closed. */
  readonly open: () => () => void;
  readonly registry: AtomRegistry.AtomRegistry;
  /**
   * For a copy about to open: whether it can take this store. One that closed is taken again only
   * for what goes on in it, as a new visit; any other copy gets a store of its own.
   */
  readonly take: () => boolean;
}

const makeStore = (
  { staysWhile }: Together,
  iii: ExtensionIii,
  memory: Memory | undefined,
  gone: () => void
): PageStore => {
  // No idle time, as in a page's own store: what no copy shows any more is let go at once.
  const registry = AtomRegistry.make({
    initialValues: [
      [consoleClient, iii],
      [pageMemory, memory],
    ],
    scheduleTask,
  });
  // For as long as the store: what it mounts goes on between one copy and the next.
  registry.mount(staysWhile);
  let copies = 0;
  let wasOpen = false;
  let isOver = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unwatch: (() => void) | undefined;
  const rest = () => {
    clearTimeout(timer);
    unwatch?.();
    unwatch = undefined;
  };
  const end = () => {
    isOver = true;
    rest();
    gone();
    registry.dispose();
  };
  const close = () => {
    rest();
    timer = setTimeout(() => {
      if (!registry.get(staysWhile)) {
        end();
        return;
      }
      timer = setTimeout(end, STAYS_FOR_MS);
      unwatch = registry.subscribe(staysWhile, (stays) => {
        if (!stays) {
          end();
        }
      });
    }, CLOSES_AFTER_MS);
  };
  return {
    open: () => {
      rest();
      copies += 1;
      wasOpen = true;
      return () => {
        copies -= 1;
        if (copies === 0) {
          close();
        }
      };
    },
    registry,
    take: () => {
      if (copies > 0) {
        return true;
      }
      if (isOver || (wasOpen && !registry.get(staysWhile))) {
        return false;
      }
      // What was read before is dated, as it is on a page opened anew.
      if (wasOpen) {
        wasOpen = false;
        registry.refresh(visit);
      }
      // Counted again from here, so that a copy React never shows leaves nothing behind.
      close();
      return true;
    },
  };
};

const stores = new WeakMap<Together, WeakMap<ExtensionIii, PageStore>>();

/** The store of the page `together` stands for, for one engine client; made by its first copy. */
export const storeFor = (
  together: Together,
  iii: ExtensionIii,
  memory: Memory | undefined
): PageStore => {
  const ofPage = stores.get(together) ?? new WeakMap<ExtensionIii, PageStore>();
  stores.set(together, ofPage);
  const known = ofPage.get(iii);
  if (known?.take() === true) {
    return known;
  }
  const store = makeStore(together, iii, memory, () => {
    if (ofPage.get(iii) === store) {
      ofPage.delete(iii);
    }
  });
  ofPage.set(iii, store);
  store.take();
  return store;
};
