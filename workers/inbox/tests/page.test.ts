import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test } from "vitest";

import { InboxError, answer } from "../src/contracts.ts";
import type { Item } from "../src/contracts.ts";
import { choose, ready, write } from "../ui/src/answer-draft.ts";
import { emptyStateFor, errorStateFor } from "../ui/src/list-state.ts";
import { answerItem, drafts, queue } from "../ui/src/state.ts";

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
  assert.deepEqual(
    await Effect.runPromise(
      AtomRegistry.getResult(registry, queue, { suspendOnWaiting: true })
    ),
    { items, stockAvailable: true }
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

test("a page-level draft mount preserves answers while a row unmounts", () => {
  const console = fakeConsole(() => ({}));
  const registry = console.registry();
  const pageMount = registry.mount(drafts);
  const rowMount = registry.mount(drafts);
  const saved = {
    [question.id]: [write("Keep this draft")],
  };
  registry.set(drafts, saved);

  rowMount();
  assert.deepEqual(registry.get(drafts), saved);
  pageMount();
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
    typedFailure(answer.id, { _tag: "InboxError", reason: "closed" })
  );
  const firstError = await Effect.runPromise(
    Effect.flip(
      AtomRegistry.getResult(registry, firstAction, {
        suspendOnWaiting: true,
      })
    )
  );
  assert.equal(firstError._tag, "InboxError");
  assert.deepEqual(
    await Effect.runPromise(AtomRegistry.getResult(registry, secondAction)),
    answeredSecond
  );
});

test("an incomplete stock list never says the Inbox is clear", () => {
  assert.notEqual(emptyStateFor(false, false).title, "All clear");
  assert.notEqual(emptyStateFor(false, true).title, "All clear");
  assert.equal(emptyStateFor(true, false).title, "All clear");
});

test("an access-denied read explains that the console identity was not accepted", () => {
  const state = errorStateFor(new InboxError({ reason: "forbidden" }));
  assert.equal(state.title, "Inbox access denied");
  assert.equal(
    state.description,
    "This console connection does not have permission to read the queue."
  );
});
