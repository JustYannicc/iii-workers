import assert from "node:assert/strict";

import { Effect } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import type { Item } from "../src/contracts.ts";
import { choose, ready, write } from "../ui/src/answer-draft.ts";
import { answerItem, queue } from "../ui/src/state.ts";

const question: Item = {
  asker: "automation",
  body: "Which option should I use?",
  expiresAt: 1_800_000_000_000,
  id: "question-1",
  kind: "question",
  prompts: [
    {
      choices: ["Keep", "Skip"],
      freeText: true,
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
    { functionId: "inbox::list", payload: { includeClosed: true } },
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
      replies: [{ choices: ["Keep"], text: "" }],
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
    replies: [{ choices: ["Keep"], text: "After review" }],
    status: "answered",
  };
  const console = fakeConsole((functionId, payload) => {
    assert.equal(functionId, "inbox::answer");
    assert.deepEqual(payload, {
      id: question.id,
      replies: [{ choices: ["Keep"], text: "After review" }],
    });
    return answered;
  });
  const registry = console.registry();
  registry.mount(answerItem);
  registry.set(answerItem, {
    id: question.id,
    replies: [{ choices: ["Keep"], text: "After review" }],
  });

  assert.deepEqual(
    await Effect.runPromise(AtomRegistry.getResult(registry, answerItem)),
    answered
  );
  assert.deepEqual(console.calls, [
    {
      functionId: "inbox::answer",
      payload: {
        id: question.id,
        replies: [{ choices: ["Keep"], text: "After review" }],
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
