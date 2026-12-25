// @vitest-environment happy-dom
// The list as an open page has it, with the console page's memory behind it: a database that is
// away for a moment takes nothing off the page, and what is shown then does not pass for fresh.
import assert from "node:assert/strict";

import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  ConsolePage,
  useAtomRefresh,
  useAtomValue,
  useStanding,
} from "iii-effect-ui/react";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { feeds } from "../../ui/src/state.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const FEED = {
  added_at: "2026-12-01T08:00:00.000Z",
  description: "",
  episodes: 3,
  followed: true,
  host: "shows.example.com",
  id: "a",
  medium: "podcast",
  private: false,
  title: "Night Trains",
};

const Probe = () => {
  const result = useAtomValue(feeds);
  const again = useAtomRefresh(feeds);
  const { kind } = useStanding(result);
  const titles = Option.match(AsyncResult.value(result), {
    onNone: () => "nothing",
    onSome: (last) => last.feeds.map(({ title }) => title).join(","),
  });
  return createElement("button", { onClick: again }, `${titles}, ${kind}`);
};

test("the list stays, and is not called fresh, when the database is away for a moment", async () => {
  let away = false;
  const host = fakeConsole((id) => {
    if (id === "podcasts::feeds::list" && away) {
      throw typedFailure(id, { _tag: "StoreUnavailable", kind: "locked" });
    }
    return { feeds: [FEED] };
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  const until = async (shown: string) => {
    await act(async () => {
      await vi.waitFor(() => {
        assert.equal(container.textContent, shown);
      });
    });
  };
  act(() => {
    root.render(
      createElement(ConsolePage, { children: createElement(Probe), host })
    );
  });
  await until("Night Trains, fresh");
  away = true;
  act(() => {
    container.querySelector("button")?.click();
  });
  await until("Night Trains, not_updated");
});
