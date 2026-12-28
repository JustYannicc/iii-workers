// @vitest-environment happy-dom
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import {
  get,
  list,
  transcribe,
  transcriptionMoved,
} from "../../src/contracts.ts";
import type { Preview, TranscriptionStatus } from "../../src/contracts.ts";
import { History } from "../../ui/src/history.tsx";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const note: Preview = {
  audio: "",
  createdAt: 1_700_000_000_000,
  id: "second",
  source: "mac",
  text: "Remember the keys",
  title: "Keys",
  truncated: false,
};

const open = async (
  recording = false,
  initial?: TranscriptionStatus,
  progress?: { offline: boolean; finished: boolean; held?: boolean }
) => {
  let status = initial;
  const item = recording ? { ...note, audio: "wav" } : note;
  const host = fakeConsole(async (id, input) => {
    if (id === list.id) {
      if (progress?.offline === true) {
        throw new Error("history offline");
      }
      return [
        { ...note, id: "first", title: "Bag" },
        progress?.finished === true ? { ...item, title: "Train" } : item,
      ];
    }
    if (id === transcribe.id) {
      const cancelling = status === "waiting";
      assert.deepEqual(input, {
        id: note.id,
        action: cancelling ? "cancel" : "queue",
      });
      status = cancelling ? undefined : "waiting";
      return { text: "" };
    }
    assert.equal(id, get.id);
    assert.deepEqual(input, { id: note.id });
    if (progress?.held === true) {
      return await Effect.runPromise(Effect.never);
    }
    if (progress?.offline === true) {
      throw new Error("temporary outage");
    }
    if (progress?.finished === true) {
      return { ...item, transcript: "Take the train" };
    }
    return status ? { ...item, transcription: status } : item;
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
  await act(async () => {
    root.render(
      createElement(ConsolePage, {
        host,
        children: createElement(History, { empty: null }),
      })
    );
    await Promise.resolve();
  });
  return { container, host };
};

const pane = async (...options: Parameters<typeof open>) => {
  const { container } = await open(...options);
  return container;
};

const opener = (container: HTMLElement) => {
  const button = container.querySelector(
    'button[aria-label="Open capture: Keys"]'
  );
  assert.ok(button instanceof HTMLButtonElement);
  return button;
};

test("Back restores the row in the pane that opened it when both panes list the same captures", async () => {
  const left = await pane();
  const right = await pane();
  const other = opener(left);
  const row = opener(right);
  await act(async () => {
    row.focus();
    row.click();
    await Promise.resolve();
  });
  const back = right.querySelector("button");
  assert.ok(back);
  assert.equal(back.textContent, "Back to captures");
  assert.equal(right.querySelector("h2")?.textContent, note.title);
  act(() => {
    back.focus();
    back.click();
  });
  assert.ok(
    document.activeElement !== other,
    "Back moved focus to the left pane"
  );
  assert.ok(
    document.activeElement === opener(right),
    "focus returns to the right pane's Keys row"
  );
  assert.ok(opener(left) === other);
});

const click = async (button: Element | null) => {
  assert.ok(button instanceof HTMLButtonElement);
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
};

test("requesting and cancelling from detail reflects the durable state", async () => {
  const page = await pane(true);
  await click(opener(page));
  const action = () => page.querySelector(".capture-detail-transcribe button");
  assert.equal(action()?.textContent, "Transcribe with Voice");
  await click(action());
  assert.match(page.textContent, /Waiting for the speech model/u);
  assert.equal(action()?.textContent, "Cancel transcription");
  await click(action());
  assert.match(page.textContent, /No transcript yet/u);
});

test("a failed recording shows its reason and a retry", async () => {
  const page = await pane(true, "silent");
  await click(opener(page));
  assert.match(page.textContent, /Voice returned no speech/u);
  assert.match(page.textContent, /Retry transcription/u);
});

test("each step of a transcription is read when it is announced, and history shows the result on Back", async () => {
  // The page reads at most once a second.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const progress = { offline: false, finished: false };
  const { container: page, host } = await open(true, "waiting", progress);
  const announce = async () => {
    await act(async () => {
      await host.fire(transcriptionMoved.id, { id: note.id });
      await vi.advanceTimersByTimeAsync(1000);
    });
  };
  await click(opener(page));
  progress.offline = true;
  await announce();
  assert.match(page.textContent, /Couldn’t update/u);
  assert.match(page.textContent, /Remember the keys/u);
  progress.offline = false;
  progress.finished = true;
  await announce();
  assert.match(page.textContent, /Take the train/u);
  await click(page.querySelector("button"));
  assert.ok(page.querySelector('button[aria-label="Open capture: Train"]'));
});

test("Back keeps the last rows and restores focus if history cannot refresh", async () => {
  const progress = { offline: false, finished: false };
  const page = await pane(true, "waiting", progress);
  await click(opener(page));
  progress.offline = true;
  await click(page.querySelector("button"));
  assert.match(page.textContent, /Couldn’t update/u);
  assert.ok(document.activeElement === opener(page));
  progress.offline = false;
  await click(page.querySelector("output button"));
  assert.doesNotMatch(page.textContent, /Couldn’t update/u);
  assert.equal(opener(page).dataset.captureId, note.id);
});

test("a recording opened again is read anew: nothing acts on what was seen of it before", async () => {
  const progress = { finished: false, held: false, offline: false };
  const page = await pane(true, "waiting", progress);
  await click(opener(page));
  assert.match(page.textContent, /Cancel transcription/u);
  await click(page.querySelector("button"));
  progress.held = true;
  await click(opener(page));
  assert.match(page.textContent, /Loading full capture/u);
  assert.equal(page.querySelector(".capture-detail-transcribe button"), null);
});
