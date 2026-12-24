import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  archive,
  archiveAll,
  continueConversation,
  deleteAll,
  describeContinue,
  describeDelete,
  describeDeleteAll,
  describeMove,
  describeShare,
  describeUnshare,
  importConversations,
  list,
  move,
  remove,
  rename,
  share,
  sharedLinks,
  unarchive,
  unshare,
} from "../src/contracts.ts";
import { chats, dataDir, offer, run, SOURCE, value } from "./support.ts";

const target = {
  conversationId: "conv-puppy",
  source: SOURCE,
  title: "Untitled",
};
const { title: _title, ...untitled } = target;

test("every action in the assistant refuses, naming the route that could, and changes nothing", async () => {
  const folder = dataDir();
  offer(chats());
  await value(call(importConversations, { source: SOURCE }), { folder });
  const before = await value(call(list, {}), { folder });
  const asked = {
    archive: call(archive, untitled),
    "archive-all": call(archiveAll, { source: SOURCE }),
    continue: call(continueConversation, { ...target, message: "and then?" }),
    delete: call(remove, target),
    "delete-all": call(deleteAll, { source: SOURCE }),
    move: call(move, { ...target, project: "Home" }),
    rename: call(rename, { ...target, title: "Chewed sofa" }),
    share: call(share, target),
    "shared-links": call(sharedLinks, { source: SOURCE }),
    unarchive: call(unarchive, untitled),
    unshare: call(unshare, target),
  };
  const { events, result } = await run(
    Effect.forEach(Object.entries(asked), ([action, effect]) =>
      Effect.map(Effect.flip(effect), (failure) => ({ action, failure }))
    ),
    { folder }
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.length, 11);
  for (const { action, failure } of result.success) {
    assert.ok(failure._tag === "NeedsAnotherRoute", action);
    assert.equal(failure.action, action);
    assert.equal(failure.source, SOURCE);
    assert.match(failure.message, /live source.*own signed-in session/u);
  }
  // Only the refusals ran: no source was asked, and each says why on its wide event.
  assert.deepEqual(
    new Set(events.map((event) => event.action)),
    new Set(Object.keys(asked).map((action) => `chat-history::${action}`))
  );
  assert.equal(events.length, 11);
  for (const event of events) {
    assert.match(String(event.refused), /export/u);
  }
  assert.deepEqual(await value(call(list, {}), { folder }), before);
});

type Describe<I> = FunctionSpec<
  { readonly arguments: I },
  { readonly summary: string },
  never
>;

/** The line of a call, as the function that describes it answers. */
const lineOf =
  <I>(describe: Describe<I>) =>
  async (input: I) => {
    const { summary } = await value(call(describe, { arguments: input }));
    return summary;
  };

const HELD = {
  conversationId: "the title beside it, which has to be its title",
};
const LONG = "A very long title ".repeat(10);
const LONG_MESSAGE = "Please go on. ".repeat(60);

test("the line of each action that would reach others says what it does, field by field", async () => {
  const samples = [{ source: "claude" }, { title: "Taxes" }];
  const crowd = { title: LONG };
  const message = { ...target, message: "and then?" };
  const project = { ...target, project: "Home" };
  assert.deepEqual(
    [
      await lineOf(describeContinue)(message),
      await lineOf(describeMove)(project),
      await lineOf(describeDelete)(target),
      await lineOf(describeShare)(target),
      await lineOf(describeUnshare)(target),
      await lineOf(describeDeleteAll)({}),
    ],
    [
      'Send "and then?" as you in the conversation "Untitled" in "standin"',
      'Move the conversation "Untitled" in "standin" into the project "Home", where whoever shares it can read it',
      'Delete the conversation "Untitled" in "standin" for good, and its shared link',
      'Make a link to the conversation "Untitled" in "standin" that anyone holding it can open',
      'Stop the shared link of the conversation "Untitled" in "standin" for everyone who has it',
      'Delete every conversation in "chatgpt" for good, and every shared link',
    ]
  );
  // A long message is shortened, and the line says how long it is.
  assert.match(
    await lineOf(describeContinue)({ ...message, message: LONG_MESSAGE }),
    /^Send "Please go on\..*…" \(840 characters\) as you in /u
  );
  const problems = await Promise.all([
    unshownFields({
      contract: continueConversation,
      crowd: { message: LONG_MESSAGE },
      held: HELD,
      lineOf: lineOf(describeContinue),
      plain: message,
      samples: [...samples, { message: "no" }],
    }),
    unshownFields({
      contract: move,
      crowd,
      held: HELD,
      lineOf: lineOf(describeMove),
      plain: project,
      samples: [...samples, { project: "Work" }],
    }),
    ...(
      [
        [remove, describeDelete],
        [share, describeShare],
        [unshare, describeUnshare],
      ] as const
    ).map(
      async ([contract, describe]) =>
        await unshownFields({
          contract,
          crowd,
          held: HELD,
          lineOf: lineOf(describe),
          plain: target,
          samples,
        })
    ),
    unshownFields({
      contract: deleteAll,
      crowd: {},
      held: {},
      lineOf: lineOf(describeDeleteAll),
      plain: { source: SOURCE },
      samples: [{ source: "claude" }],
    }),
  ]);
  assert.deepEqual(problems.flat(), []);
});

test("a write takes no field it does not know, and says which", () => {
  // As an agent's call arrives: plain JSON.
  assert.throws(
    () =>
      Schema.decodeUnknownSync(importConversations.input)({ keepAll: true }),
    /it takes no field keepAll/u
  );
});
