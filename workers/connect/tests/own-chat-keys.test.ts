// The keys connect makes itself for iii's own chats (src/own-chat-keys.ts): one for each chat the
// operator names, saved for connect alone before it works, never a second one, none by itself after
// a person withdrew it, and apart from the keys a person made.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect, Exit, Fiber, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import {
  addClient,
  mcpClientsListLive,
  mcpClientsRevokeLive,
  mcpClientsShownLive,
} from "../src/mcp-clients.ts";
import { operatorFromEnv, ownChatsProblem } from "../src/operator.ts";
import {
  keepOwnChatKeys,
  makeOwnChatKeys,
  mcpClientsMakeOwnLive,
} from "../src/own-chat-keys.ts";
import { makeWorld, open } from "./harness.ts";

const CHATS = ["Codex in iii", "Claude Code in iii"];
const KEY = /^[0-9a-f]{64}$/u;
const PERSONS = "ab".repeat(32);

const world = (own_chats: readonly string[] = CHATS) => {
  const made = makeWorld({ own_chats });
  const opened = open(made);
  onTestFinished(opened.close);
  /** The keys saved for clients of the door, by the name each is saved under. */
  const keys = () =>
    [...made.secrets].filter(([name]) => name.startsWith("MCP_SERVER_CLIENT_"));
  return { keys, made, run: opened.run };
};

const listed = mcpClientsListLive.handler({}).pipe(
  Effect.provideService(CurrentInvocation, {
    caller: {
      function: undefined,
      invocation: undefined,
      worker: "mcp-server",
    },
    functionId: "connect::mcp-clients::list",
    invocationId: "test",
    recognised: Effect.succeed("recognised" as const),
    within: undefined,
  })
);
const shown = mcpClientsShownLive
  .handler({})
  .pipe(Effect.map(({ clients }) => clients));

/** A press on the page for a new key. */
const ask = (label: string) => mcpClientsMakeOwnLive.handler({ label });

test("each named chat gets one key, saved for connect alone, and a second start makes none", async () => {
  const { keys, made, run } = world();
  const exit = await run(
    Effect.gen(function* twice() {
      const first = yield* makeOwnChatKeys;
      const saved = keys();
      const again = yield* makeOwnChatKeys;
      return { again, door: yield* listed, first, page: yield* shown, saved };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { again, door, first, page, saved } = exit.value;
  assert.deepEqual([first, again], [[], []]);
  assert.deepEqual(keys(), saved);
  assert.equal(saved.length, 2);
  for (const [name, key] of saved) {
    assert.match(name, /_(?:CODEX|CLAUDE_CODE)_IN_III_[0-9A-F]{12}_TOKEN$/u);
    assert.match(key, KEY);
    assert.deepEqual(made.readersOf.get(name) ?? [], []);
  }
  // The door is told what it checks a key by, and the page that iii made it: neither says the key.
  const digests = saved.map(([, key]) =>
    createHash("sha256").update(key, "ascii").digest("hex")
  );
  assert.deepEqual(
    new Set(door.clients.map(({ digest }) => digest)),
    new Set(digests)
  );
  assert.deepEqual(
    Object.fromEntries(page.map(({ label, own }) => [label, own])),
    { "Claude Code in iii": true, "Codex in iii": true }
  );
  for (const [, key] of saved) {
    assert.ok(!JSON.stringify([door, page]).includes(key));
  }
});

test("with no chat named, connect makes no key", async () => {
  const { keys, run } = world([]);
  const exit = await run(makeOwnChatKeys);
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual([exit.value, keys()], [[], []]);
});

test("a key a person withdrew is not made again by itself, only when they ask for it", async () => {
  const { keys, run } = world(["Codex in iii"]);
  const exit = await run(
    Effect.gen(function* withdrawn() {
      yield* makeOwnChatKeys;
      const [first] = keys();
      const early = yield* ask("Codex in iii");
      const [row] = yield* shown;
      yield* mcpClientsRevokeLive.handler({ id: row?.id ?? "" });
      const missing = yield* makeOwnChatKeys;
      const gone = {
        keys: keys(),
        page: yield* mcpClientsShownLive.handler({}),
      };
      const stranger = yield* ask("Another chat");
      // Two presses at once are one key.
      const presses = yield* Effect.all(
        [ask("Codex in iii"), ask("Codex in iii")],
        { concurrency: "unbounded" }
      );
      const page = yield* mcpClientsShownLive.handler({});
      yield* makeOwnChatKeys;
      return { early, first, gone, missing, page, presses, stranger };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { early, first, gone, missing, page, presses, stranger } = exit.value;
  assert.deepEqual([early, stranger], [{ made: false }, { made: false }]);
  assert.deepEqual([missing, gone.keys, gone.page.clients], [[], [], []]);
  assert.deepEqual(gone.page.withdrawn, ["Codex in iii"]);
  assert.deepEqual(presses, [{ made: true }, { made: false }]);
  assert.deepEqual([page.clients.length, page.withdrawn], [1, undefined]);
  assert.equal(keys().length, 1);
  assert.notEqual(keys()[0]?.[1], first?.[1]);
});

test("revoking a key a person made leaves no mark for iii's own chats", async () => {
  const { run } = world(["Codex in iii"]);
  const exit = await run(
    Effect.gen(function* theirs() {
      const added = yield* addClient("Codex in iii", Redacted.make(PERSONS));
      yield* mcpClientsRevokeLive.handler({
        id: "id" in added ? added.id : "",
      });
      yield* makeOwnChatKeys;
      return yield* mcpClientsShownLive.handler({});
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.withdrawn, undefined);
  assert.deepEqual(
    exit.value.clients.map(({ own }) => own),
    [true]
  );
});

test("a key that could not be saved opens nothing, and is made a minute later", async () => {
  const { keys, made, run } = world(["Codex in iii"]);
  made.failNextWrite = true;
  const exit = await run(
    Effect.gen(function* later() {
      const keeping = yield* Effect.forkChild(keepOwnChatKeys);
      yield* TestClock.adjust("30 seconds");
      const before = { clients: yield* shown, keys: keys() };
      yield* TestClock.adjust("31 seconds");
      yield* Fiber.join(keeping);
      return { after: yield* shown, before };
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, before } = exit.value;
  assert.deepEqual(before, { clients: [], keys: [] });
  assert.deepEqual([after.length, keys().length], [1, 1]);
});

test.each([
  [undefined, [], false],
  ["", [], false],
  ['["Codex in iii"]', ["Codex in iii"], false],
  ["Codex in iii", [], true],
  ['["a", "a"]', [], true],
  ['[""]', [], true],
  ['{"a": 1}', [], true],
])("CONNECT_OWN_CHATS %s names %j", (given, names, problem) => {
  assert.deepEqual(
    operatorFromEnv({ CONNECT_OWN_CHATS: given }).ownChats,
    names
  );
  assert.equal(ownChatsProblem(given) !== undefined, problem);
});
