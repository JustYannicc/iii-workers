// @vitest-environment happy-dom
// A page opened, left and opened again in one tab: what its reads last answered is there at once,
// never passed off as live, and nothing else of the page is.
import assert from "node:assert/strict";

import { Deferred, Effect, Schema } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { call } from "iii-effect/client";
import { defineFunction } from "iii-effect/contract";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, onTestFinished, test, vi } from "vitest";

import { callNow, consoleClient, live, query } from "../src/index.ts";
import {
  ConsolePage,
  LastUpdate,
  useAtom,
  useAtomRefresh,
  useAtomValue,
  useStanding,
} from "../src/react.tsx";
import { fakeConsole, typedFailure } from "../src/testing.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.useRealTimers();
});

class Refused extends Schema.TaggedError<Refused>()("Refused", {
  reason: Schema.Literals(["not_yours", "store_away"]),
}) {}

const Words = Schema.Struct({ words: Schema.Array(Schema.String) });
const contract = {
  description: "Lists words.",
  error: Refused,
  input: Schema.Struct({}),
  output: Words,
  readOnly: true,
} as const;
const list = defineFunction({ ...contract, id: "words::list" });
const secret = defineFunction({
  ...contract,
  id: "words::secret",
  observable: false,
});
const credential = defineFunction({
  ...contract,
  id: "words::credential",
  returnsCredential: "The person's own page; an agent has no use for it.",
});

type Answer = () => typeof Words.Encoded | Promise<typeof Words.Encoded>;
const says =
  (...words: string[]): Answer =>
  () => ({ words });
/** Not answered while the test runs. */
const waits: Answer = async () => await Effect.runPromise(Effect.never);
const refuses =
  (reason: Refused["reason"]): Answer =>
  () => {
    throw typedFailure(list.id, { _tag: "Refused", reason });
  };
const fails =
  (code: string): Answer =>
  () => {
    throw Object.assign(new Error(code), { code });
  };

const add = defineFunction({
  ...contract,
  id: "words::add",
  onBehalf: "nobody_else",
  readOnly: undefined,
});
const pointedElsewhere = "words::on-config-change";

/** The console's tab on an engine whose functions answer `answer`, until `answers` changes it. */
const tab = (first: Answer) => {
  let answer = first;
  return {
    answers: (next: Answer) => {
      answer = next;
    },
    host: fakeConsole(async () => await answer()),
  };
};

type Read = Atom.Atom<AsyncResult.AsyncResult<typeof Words.Type, Error>>;

/** A page of one read: its words, a field, and a button that acts on what is shown. */
const page = (read: Read) => {
  const typed = Atom.make("").pipe(Atom.keepAlive);
  return () => {
    const result = useAtomValue(read);
    const refresh = useAtomRefresh(read);
    const [text, setText] = useAtom(typed);
    const { kind } = useStanding(result);
    const words = AsyncResult.value(result);
    return createElement(
      "div",
      null,
      createElement(LastUpdate, { onRetry: refresh, result }),
      createElement(
        "p",
        null,
        words._tag === "Some" ? words.value.words.join(", ") : "nothing"
      ),
      createElement("input", {
        onChange: (event: { readonly target: { readonly value: string } }) => {
          setText(event.target.value);
        },
        value: text,
      }),
      createElement(
        "button",
        {
          disabled: kind !== "fresh",
          id: "act",
          onClick: () => {
            setText("typed");
          },
          type: "button",
        },
        "Remove"
      )
    );
  };
};

interface Options {
  readonly forgetOn?: readonly string[];
  readonly remember?: boolean;
}

/** Opens a page, says what its first paint showed, and leaves it again with `leave`. */
const visit = (
  { host }: ReturnType<typeof tab>,
  Page: ReturnType<typeof page>,
  options: Options = {}
) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let open = true;
  const leave = () => {
    if (open) {
      open = false;
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  };
  onTestFinished(leave);
  act(() => {
    root.render(
      createElement(ConsolePage, {
        children: createElement(Page),
        host,
        ...options,
      })
    );
  });
  const seen = () => {
    const button = container.querySelector("#act");
    return {
      locked: button?.hasAttribute("disabled"),
      status: container.querySelector("output")?.textContent ?? "",
      words: container.querySelector("p")?.textContent,
    };
  };
  return {
    first: seen(),
    leave,
    press: () => {
      act(() => {
        container.querySelector<HTMLButtonElement>("#act")?.click();
      });
    },
    typed: () => container.querySelector("input")?.value,
    /** Waits until the page shows this. */
    until: async (expected: Partial<ReturnType<typeof seen>>) => {
      await act(async () => {
        await vi.waitFor(() => {
          assert.deepEqual({ ...seen(), ...expected }, seen());
        });
      });
    },
  };
};

const FRESH = { locked: false, status: "" };
const NOTHING = { locked: true, status: "", words: "nothing" };

/** Reads "one" on a first visit, and leaves. */
const readOnce = async (read: Read, options?: Options) => {
  const engine = tab(says("one"));
  const Page = page(read);
  const first = visit(engine, Page, options);
  assert.deepEqual(first.first, NOTHING);
  await first.until({ ...FRESH, words: "one" });
  first.leave();
  return { engine, Page };
};

test("coming back shows the last answer at once, as being updated, and then the fresh one", async () => {
  const { engine, Page } = await readOnce(query(list, {}));
  engine.answers(says("one", "two"));
  const back = visit(engine, Page);
  assert.deepEqual(back.first, {
    locked: true,
    status: "Updating…",
    words: "one",
  });
  await back.until({ ...FRESH, words: "one, two" });
});

test("a fresh answer that cannot be had leaves the last one, with its age and its buttons locked", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { engine, Page } = await readOnce(query(list, {}));
  vi.setSystemTime(Date.now() + 5 * 60_000);
  engine.answers(fails("TIMEOUT"));
  const back = visit(engine, Page);
  await back.until({
    locked: true,
    status: "Couldn’t update. This is from 5 min ago. Try again",
    words: "one",
  });
});

for (const [name, answer] of [
  ["its typed refusal", refuses("not_yours")],
  ["the rules' refusal", fails("FORBIDDEN")],
  ["a code nobody knows", fails("SOMETHING_NEW")],
] as const) {
  test(`${name} clears what was there, for good`, async () => {
    const { engine, Page } = await readOnce(query(list, {}));
    engine.answers(answer);
    const back = visit(engine, Page);
    assert.equal(back.first.words, "one");
    await back.until(NOTHING);
    back.leave();
    engine.answers(waits);
    assert.deepEqual(visit(engine, Page).first, NOTHING);
  });
}

test("a typed failure the read calls unavailable leaves the last answer", async () => {
  const { engine, Page } = await readOnce(
    query(list, {}, [], {
      unavailable: (failure) =>
        failure instanceof Refused && failure.reason === "store_away",
    })
  );
  engine.answers(refuses("store_away"));
  const back = visit(engine, Page);
  await back.until({
    locked: true,
    status: "Couldn’t update. This is from less than a minute ago. Try again",
    words: "one",
  });
});

test("what is typed ends with the page", async () => {
  const { engine, Page } = await readOnce(query(list, {}));
  const second = visit(engine, Page);
  await second.until(FRESH);
  second.press();
  assert.equal(second.typed(), "typed");
  second.leave();
  const back = visit(engine, Page);
  assert.equal(back.typed(), "");
  await back.until(FRESH);
});

for (const [name, read, options] of [
  ["a page that opts out", query(list, {}), { remember: false }],
  ["a read that opts out", query(list, {}, [], { remember: false }), {}],
  ["a function nobody may observe", query(secret, {}), {}],
  [
    "a credential, even when asked to",
    query(credential, {}, [], { remember: true }),
    {},
  ],
  ["a read of one's own without a name", live(() => call(list, {}), []), {}],
] as const) {
  test(`${name} leaves nothing behind`, async () => {
    const { engine, Page } = await readOnce(read, options);
    engine.answers(waits);
    assert.deepEqual(visit(engine, Page, options).first, NOTHING);
  });
}

test("a read of one's own with a name is remembered", async () => {
  const { engine, Page } = await readOnce(
    live(() => call(list, {}), [], { remember: "words" })
  );
  engine.answers(waits);
  assert.equal(visit(engine, Page).first.words, "one");
});

test("another engine client starts with nothing", async () => {
  const { Page } = await readOnce(query(list, {}));
  assert.deepEqual(visit(tab(waits), Page).first, NOTHING);
});

test("an answer is dropped an hour after the page closed", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const { engine, Page } = await readOnce(query(list, {}));
  engine.answers(waits);
  vi.advanceTimersByTime(59 * 60_000);
  const back = visit(engine, Page);
  assert.equal(back.first.words, "one");
  back.leave();
  vi.advanceTimersByTime(61 * 60_000);
  assert.deepEqual(visit(engine, Page).first, NOTHING);
});

test("a computer whose clock was set back does not make old data live", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { engine, Page } = await readOnce(query(list, {}));
  vi.setSystemTime(Date.now() - 60 * 60_000);
  engine.answers(says("two"));
  const back = visit(engine, Page);
  assert.deepEqual(back.first, {
    locked: true,
    status: "Updating…",
    words: "one",
  });
  await back.until({ ...FRESH, words: "two" });
});

/** A page whose list follows `add`, seen once and left. */
const withAdd = async () => {
  const seen = await readOnce(query(list, {}, [add]));
  const registry = seen.engine.host.registry();
  return {
    ...seen,
    adding: async () =>
      await callNow(registry.get(consoleClient), add, {}).catch(() => null),
  };
};

test("what a write may have changed does not come back, even when the page closed before it ended", async () => {
  const { adding, engine, Page } = await withAdd();
  engine.answers(waits);
  void adding();
  assert.deepEqual(visit(engine, Page).first, NOTHING);
});

test("an answer read while a write ran does not come back once the write has ended unheard", async () => {
  const { adding, engine, Page } = await withAdd();
  const ends = Deferred.makeUnsafe<typeof Words.Type>();
  engine.answers(async () => await Effect.runPromise(Deferred.await(ends)));
  const written = adding();
  engine.answers(says("one"));
  const during = visit(engine, Page);
  await during.until({ ...FRESH, words: "one" });
  during.leave();
  Deferred.doneUnsafe(ends, Effect.succeed({ words: [] }));
  await written;
  engine.answers(waits);
  assert.deepEqual(visit(engine, Page).first, NOTHING);
});

test("a change heard right before leaving is not undone by the answer from before it", async () => {
  const { engine, Page } = await withAdd();
  const open = visit(engine, Page);
  await open.until(FRESH);
  engine.answers(waits);
  await act(async () => {
    await engine.host.fire(add.id);
  });
  open.leave();
  assert.deepEqual(visit(engine, Page).first, NOTHING);
});

test("a change heard while the last answer is shown takes it away at once", async () => {
  const { engine, Page } = await withAdd();
  engine.answers(waits);
  const back = visit(engine, Page);
  assert.equal(back.first.words, "one");
  await act(async () => {
    await engine.host.fire(add.id);
  });
  await back.until(NOTHING);
});

test("a call that points the worker elsewhere clears everything, with the page closed too", async () => {
  const options = { forgetOn: [pointedElsewhere] };
  const { engine, Page } = await readOnce(query(list, {}), options);
  engine.answers(waits);
  const back = visit(engine, Page, options);
  assert.equal(back.first.words, "one");
  back.leave();
  await engine.host.fire(pointedElsewhere);
  assert.deepEqual(visit(engine, Page, options).first, NOTHING);
});

test("a lost connection may have hidden such a call, so nothing from before it is shown", async () => {
  const options = { forgetOn: [pointedElsewhere] };
  const { engine, Page } = await readOnce(query(list, {}), options);
  engine.host.connection("reconnecting");
  engine.host.connection("connected");
  engine.answers(waits);
  assert.deepEqual(visit(engine, Page, options).first, NOTHING);
});

test("a console that cannot say so keeps nothing of such a page", async () => {
  const options = { forgetOn: [pointedElsewhere] };
  const engine = tab(says("one"));
  engine.host.refuseObserve();
  const Page = page(query(list, {}));
  const first = visit(engine, Page, options);
  await first.until({ ...FRESH, words: "one" });
  first.leave();
  engine.answers(waits);
  assert.deepEqual(visit(engine, Page, options).first, NOTHING);
});

test("a read may say itself which failures leave its last answer", async () => {
  const { engine, Page } = await readOnce(
    query(list, {}, [], { unavailable: () => false })
  );
  engine.answers(fails("TIMEOUT"));
  await visit(engine, Page).until(NOTHING);
});
