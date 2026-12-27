import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test, vi } from "vitest";

import { InboxError, answer } from "../src/contracts.ts";
import type { Item } from "../src/contracts.ts";
import {
  answerErrorMessage,
  choose,
  ready,
  unsent,
  write,
} from "../ui/src/answer-draft.ts";
import { emptyStateFor, errorStateFor } from "../ui/src/list-state.ts";
import { answerItem, drafts, queue, showHistory } from "../ui/src/state.ts";

const question: Item = {
  asker: "automation",
  body: "Which option should I use?",
  expiresAt: 1_800_000_000_000,
  id: "q-1",
  kind: "question",
  prompts: [
    {
      choices: ["Keep", "Skip"],
      freeText: false,
      label: "Choose an action",
      multiple: false,
    },
  ],
  raisedAt: 1_799_999_000_000,
  status: "open",
  title: "A question needs an answer",
};

test("the page lists pending items and outcomes, then refreshes on local and stock events", async () => {
  let items: Item[] = [question];
  const console = fakeConsole(() => ({ items, stockAvailable: true }));
  const registry = console.registry();
  registry.mount(queue);

  assert.deepEqual(
    await Effect.runPromise(AtomRegistry.getResult(registry, queue)),
    { items: [question], stockAvailable: true }
  );
  assert.deepEqual(console.calls, [
    {
      functionId: "inbox::list",
      payload: { includeClosed: true, scope: "all" },
    },
  ]);
  assert.deepEqual(
    console.observers.map((observer) => observer.source).toSorted(),
    [
      "inbox::answer",
      "inbox::on-raised",
      "inbox::on-settled",
      "inbox::refresh",
      "inbox::sweep",
    ].toSorted()
  );

  items = [
    {
      ...question,
      replies: [{ choices: ["Keep"] }],
      status: "answered",
    },
  ];
  await console.fire("inbox::on-settled");
  assert.deepEqual(
    await Effect.runPromise(
      AtomRegistry.getResult(registry, queue, { suspendOnWaiting: true })
    ),
    { items, stockAvailable: true }
  );

  items = [{ ...question, status: "expired" }];
  await console.fire("inbox::refresh");
  // The second change within a second is read when that second is over.
  await vi.waitFor(
    () => {
      const read = registry.get(queue);
      assert.ok(AsyncResult.isSuccess(read));
      assert.deepEqual(read.value, { items, stockAvailable: true });
    },
    { timeout: 5000 }
  );
});

test("the page submits exactly the selected replies for one item", async () => {
  const answered: Item = {
    ...question,
    replies: [{ choices: ["Keep"] }],
    status: "answered",
  };
  const console = fakeConsole((functionId, payload) => {
    assert.equal(functionId, "inbox::answer");
    assert.deepEqual(payload, {
      id: question.id,
      replies: [{ choices: ["Keep"] }],
    });
    return answered;
  });
  const registry = console.registry();
  const submit = answerItem(question.id);
  registry.mount(submit);
  registry.set(submit, {
    id: question.id,
    replies: [{ choices: ["Keep"] }],
  });

  assert.deepEqual(
    await Effect.runPromise(AtomRegistry.getResult(registry, submit)),
    answered
  );
  assert.deepEqual(console.calls, [
    {
      functionId: "inbox::answer",
      payload: {
        id: question.id,
        replies: [{ choices: ["Keep"] }],
      },
    },
  ]);
});

test("typing and choosing stay mutually exclusive in a prompt reply", () => {
  const prompt = {
    choices: ["Keep", "Skip"],
    freeText: true,
    multiple: false,
  };
  const choice = choose(prompt, { choices: [], text: "Old text" }, "Keep");
  assert.deepEqual(choice, { choices: ["Keep"] });
  assert.deepEqual(write("A written answer"), {
    choices: [],
    text: "A written answer",
  });

  const multiple = { ...prompt, multiple: true };
  assert.deepEqual(choose(multiple, { choices: ["Keep"] }, "Skip"), {
    choices: ["Keep", "Skip"],
  });

  const prompts = [
    {
      choices: ["Keep", "Skip"],
      freeText: true,
      label: "Action",
      multiple: false,
    },
    { choices: [], freeText: true, label: "Why", multiple: false },
  ];
  assert.equal(
    ready(prompts, [{ choices: ["Keep"] }, { choices: [], text: " " }]),
    false
  );
  assert.equal(
    ready(prompts, [{ choices: ["Keep"] }, { choices: [], text: "Because" }]),
    true
  );
  assert.equal(ready(prompts, []), false);
});

/** The list as the page reads it, with what waits in chats among it. */
const listed = (...items: Item[]) => ({ items, stockAvailable: true });

test("an answer counts as unsent only once it was begun, and while its item waits", () => {
  const begun = { "q-1": [{ choices: [] }, { choices: ["Keep"] }] };
  assert.equal(unsent(begun, listed(question)), true);
  assert.equal(unsent({ "q-1": [write("Why")] }, listed(question)), true);
  assert.equal(unsent({ "q-1": [write(" ")] }, listed(question)), false);
  assert.equal(
    unsent(begun, listed({ ...question, status: "answered" })),
    false
  );
  // Expired in its chat: it stays open there, and takes no answer here.
  assert.equal(unsent(begun, listed({ ...question, prompts: [] })), false);
  assert.equal(unsent(begun, listed()), false);
  // The list, or what waits in chats, could not be read: the question may still be there.
  assert.equal(unsent(begun, { items: [], stockAvailable: false }), true);
  assert.equal(unsent(begun, undefined), true);
});

test("returning from History cannot submit a second answer while the first is pending", async () => {
  const pending = Promise.withResolvers<Item>();
  const console = fakeConsole(async () => await pending.promise);
  const registry = console.registry();
  const { id, prompts } = question;
  const replies = [{ choices: ["Keep"] }];
  registry.mount(showHistory);
  registry.mount(drafts);
  const hideDraft = registry.mount(drafts);
  const hideAction = registry.mount(answerItem(id));
  registry.set(drafts, { [id]: replies });
  const submitIfEnabled = () => {
    const current = answerItem(id);
    const saved = registry.get(drafts)[id] ?? [];
    if (ready(prompts, saved) && !registry.get(current).waiting) {
      registry.set(current, { id, replies: saved });
    }
  };
  submitIfEnabled();
  assert.equal(registry.get(answerItem(id)).waiting, true);
  registry.set(showHistory, true);
  hideDraft();
  hideAction();

  // Wait for the registry to finish removing unmounted row atoms.
  const removed = Promise.withResolvers<boolean>();
  const hideRow = registry.mount(
    Atom.make((get) => {
      get.addFinalizer(() => {
        removed.resolve(true);
      });
      return id;
    })
  );
  hideRow();
  await removed.promise;

  registry.set(showHistory, false);
  registry.mount(drafts);
  registry.mount(answerItem(id));
  assert.deepEqual(registry.get(drafts)[id], replies);
  submitIfEnabled();
  assert.deepEqual(console.calls, [
    { functionId: answer.id, payload: { id, replies } },
  ]);
  pending.resolve({ ...question, status: "answered", replies });
  const saved = await Effect.runPromise(
    AtomRegistry.getResult(registry, answerItem(id), { suspendOnWaiting: true })
  );
  assert.equal(saved.status, "answered");
  // What was sent is no draft any more.
  assert.deepEqual(registry.get(drafts), {});
  registry.dispose();
});

test("each item's answer state keeps its own pending and failure result", async () => {
  const second: Item = { ...question, id: "q-2" };
  const pending = Promise.withResolvers<Item>();
  const answeredSecond: Item = {
    ...second,
    replies: [{ choices: ["Skip"] }],
    status: "answered",
  };
  const console = fakeConsole(async (functionId, payload) => {
    assert.equal(functionId, answer.id);
    const input = Schema.decodeUnknownSync(answer.input)(payload);
    if (input.id === question.id) {
      return await pending.promise;
    }
    return answeredSecond;
  });
  const registry = console.registry();
  const firstAction = answerItem(question.id);
  const secondAction = answerItem(second.id);
  registry.mount(firstAction);
  registry.mount(secondAction);

  registry.set(firstAction, {
    id: question.id,
    replies: [{ choices: ["Keep"] }],
  });
  assert.equal(registry.get(firstAction).waiting, true);
  assert.equal(registry.get(secondAction).waiting, false);

  registry.set(secondAction, {
    id: second.id,
    replies: [{ choices: ["Skip"] }],
  });
  assert.deepEqual(
    await Effect.runPromise(AtomRegistry.getResult(registry, secondAction)),
    answeredSecond
  );
  assert.equal(registry.get(firstAction).waiting, true);

  pending.reject(
    typedFailure(answer.id, { _tag: "InboxError", reason: "forbidden" })
  );
  const firstError = await Effect.runPromise(
    Effect.flip(
      AtomRegistry.getResult(registry, firstAction, {
        suspendOnWaiting: true,
      })
    )
  );
  assert.equal(
    answerErrorMessage(firstError),
    "This console connection does not have permission to answer questions."
  );
  assert.deepEqual(
    await Effect.runPromise(AtomRegistry.getResult(registry, secondAction)),
    answeredSecond
  );
});

test("the page keeps the word that only what waits in chats is listed", async () => {
  const shown = { items: [], onlyChats: true, stockAvailable: true };
  const console = fakeConsole(() => shown);
  const registry = console.registry();
  registry.mount(queue);
  assert.deepEqual(
    await Effect.runPromise(AtomRegistry.getResult(registry, queue)),
    shown
  );
});

test("an incomplete stock list never says the Inbox is clear", () => {
  assert.notEqual(emptyStateFor(false, false).title, "All clear");
  assert.notEqual(emptyStateFor(false, true).title, "All clear");
  assert.equal(emptyStateFor(true, false).title, "All clear");
  assert.equal(
    emptyStateFor(true, false, true).title,
    "Nothing waits in chats"
  );
  assert.equal(emptyStateFor(false, false, true).title, "List incomplete");
});

test("a console connection without a grant is told where to answer instead", () => {
  const state = errorStateFor(new InboxError({ reason: "forbidden" }));
  assert.equal(state.title, "Not shown in the console");
  assert.match(state.description, /approvals page on your phone/u);
  assert.match(state.description, /from your terminal/u);
});
