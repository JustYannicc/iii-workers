// How much an agent may make up over a chat, and what a yes and a no change.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import {
  person,
  calls,
  answers,
  withRules,
  PACKED,
  FETCH,
  asks,
  gave,
  piece,
  refused,
} from "./stand-ins.ts";

test("a refused address counts as nothing, one that failed counts", async () => {
  const long = `https://example.com/${"word-".repeat(500)}`;
  const faq = "https://docs.example.org/faq";
  assert.equal(await asks(faq, [person("go"), ...refused("c1", long)]), false);
  assert.equal(
    await asks(faq, [
      person("go"),
      calls("c1", FETCH, { url: long }),
      answers("c1", FETCH, "timed out", true),
    ]),
    true
  );
  // The same while this worker asked about it, before and after the person said no.
  const entries = [person("go")];
  await withRules({ chats: { s1: { entries } } }, (ask) =>
    Effect.gen(function* refusing() {
      yield* ask(FETCH, { url: long });
      assert.equal(
        (yield* ask(FETCH, { url: faq })).decision,
        "needs_approval"
      );
      entries.push(...refused("c1", long));
      assert.equal((yield* ask(FETCH, { url: faq })).decision, "allow");
    })
  );
});

test("an address that ran without being asked about is no yes, nor is one before the chat was read again", async () => {
  const spent = Array.from({ length: 16 }, (_, n) =>
    gave(`c${n}`, FETCH, { url: piece(n) }, "a page")
  ).flat();
  const packed = gave("p", FETCH, { url: PACKED }, "a page");
  const entries = [person("go"), ...spent, ...packed, person("and?")];
  await withRules({ chats: { s1: { entries } } }, (ask) =>
    Effect.gen(function* reading() {
      const next = { url: piece(20) };
      assert.equal((yield* ask(FETCH, next)).decision, "needs_approval");
      // The person edits a message: the chat is read again from its start.
      entries.splice(-1, 1, person("and now?"));
      assert.equal((yield* ask(FETCH, next)).decision, "needs_approval");
      const both = yield* Effect.all(
        [ask(FETCH, next), ask(FETCH, { url: piece(21) })],
        { concurrency: 2 }
      );
      assert.deepEqual(
        both.map(({ decision }) => decision),
        ["needs_approval", "needs_approval"]
      );
    })
  );
});

test("podcasts followed at made-up addresses count together, however they were called", async () => {
  const follow = "podcasts::feeds::follow";
  const spent = Array.from({ length: 16 }, (_, n) =>
    n % 2 === 0
      ? gave(`c${n}`, follow, { address: piece(n) }, "followed")
      : gave(
          `c${n}`,
          "agent_call",
          { function: follow, payload: { address: piece(n) } },
          "followed"
        )
  ).flat();
  const asked = async (entries: typeof spent) => {
    const { value } = await withRules({ chats: { s1: { entries } } }, (ask) =>
      ask(follow, { address: piece(20) })
    );
    return value.decision;
  };
  assert.equal(await asked([person("go")]), "allow");
  assert.equal(await asked([person("go"), ...spent]), "needs_approval");
});

test("a yes goes on past an address longer than what a yes adds", async () => {
  const entries = [person("see https://example.com/")];
  const long = `https://example.com/${"word-".repeat(430)}`;
  await withRules({ chats: { s1: { entries } } }, (ask) =>
    Effect.gen(function* longYes() {
      assert.equal(
        (yield* ask(FETCH, { url: long })).decision,
        "needs_approval"
      );
      entries.push(...gave("yes", FETCH, { url: long }, "a page"));
      assert.equal((yield* ask(FETCH, { url: piece(1) })).decision, "allow");
    })
  );
});

test("several addresses asked about at once count together", async () => {
  const chats = { s1: { entries: [person("go")] } };
  const { value } = await withRules({ chats }, (ask) =>
    Effect.all(
      Array.from({ length: 20 }, (_, n) => ask(FETCH, { url: piece(n) })),
      { concurrency: "unbounded" }
    )
  );
  const ran = value.filter(({ decision }) => decision === "allow").length;
  assert.ok(ran > 5 && ran < 18, String(ran));
});

test("chats that share only that an agent started them do not share a count", async () => {
  const spent = Array.from({ length: 16 }, (_, n) =>
    gave(`c${n}`, FETCH, { url: piece(n) }, "a page")
  ).flat();
  const metadata = { spawned_by: "agent" };
  const chats = {
    one: { entries: [person("go"), ...spent], metadata },
    two: { entries: [person("go")], metadata },
  };
  await withRules({ chats }, (ask) =>
    Effect.gen(function* apart() {
      const next = { url: piece(20) };
      assert.equal((yield* ask(FETCH, next, "one")).decision, "needs_approval");
      assert.equal((yield* ask(FETCH, next, "two")).decision, "allow");
    })
  );
});

test("the count per site goes over the chats an agent started, and up to a higher limit after a yes", async () => {
  const spent = Array.from({ length: 16 }, (_, n) => [
    calls(`c${n}`, FETCH, { url: piece(n) }),
    answers(`c${n}`, FETCH, "a page"),
  ]).flat();
  const root = { entries: [person("see https://example.com/"), ...spent] };
  const child = {
    entries: [person("look")],
    metadata: { parent_session_id: "s1" },
  };
  const chats = { child, other: { entries: [person("go")] }, s1: root };
  await withRules({ chats }, (ask) =>
    Effect.gen(function* counted() {
      const next = { url: piece(20) };
      const first = yield* ask(FETCH, next);
      assert.equal(first.decision, "needs_approval");
      assert.match(first.reason ?? "", /many web addresses on this site/u);
      assert.equal(
        (yield* ask(FETCH, next, "child")).decision,
        "needs_approval"
      );
      assert.equal((yield* ask(FETCH, next, "other")).decision, "allow");
      // Refused, and then the plain home page opened: no yes, so nothing changes.
      root.entries.push(
        ...refused("no", piece(20)),
        calls("home", FETCH, { url: "https://example.com/" }),
        answers("home", FETCH, "a page")
      );
      assert.equal(
        (yield* ask(FETCH, { url: piece(21) })).decision,
        "needs_approval"
      );
      // The person lets one through: the site goes on for this chat, not for the child.
      assert.equal((yield* ask(FETCH, next)).decision, "needs_approval");
      root.entries.push(
        calls("yes", FETCH, next),
        answers("yes", FETCH, "a page")
      );
      assert.equal((yield* ask(FETCH, { url: piece(21) })).decision, "allow");
      assert.equal(
        (yield* ask(FETCH, { url: piece(21) }, "child")).decision,
        "needs_approval"
      );
      const far = `https://example.com/${"word-".repeat(420)}`;
      assert.equal(
        (yield* ask(FETCH, { url: far })).decision,
        "needs_approval"
      );
    })
  );
});

const spentOn = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, n) =>
    gave(`c${from + n}`, FETCH, { url: piece(from + n) }, "a page")
  ).flat();

test("chats of one conversation share its count when all are first asked about at once", async () => {
  const metadata = { parent_session_id: "s1" };
  const chats = {
    a: { entries: [person("go"), ...spentOn(6, 12)], metadata },
    b: { entries: [person("go"), ...spentOn(12, 18)], metadata },
    c: { entries: [person("go"), ...spentOn(18, 23)], metadata },
    s1: { entries: [person("go"), ...spentOn(0, 6)] },
  };
  const next = { url: piece(24) };
  await withRules({ chats }, (ask) =>
    Effect.gen(function* together() {
      yield* Effect.all(
        ["s1", "a", "b", "c"].map((session) => ask(FETCH, next, session)),
        { concurrency: "unbounded" }
      );
      const after = yield* Effect.all(
        ["s1", "a", "b", "c"].map((session) => ask(FETCH, next, session))
      );
      assert.deepEqual(
        after.map(({ decision }) => decision),
        Array.from({ length: 4 }, () => "needs_approval")
      );
    })
  );
});

const NOTE = {
  headers: { "x-note": "a few plain words" },
  url: "https://example.com/",
};
const LONG_NOTE = {
  headers: { "x-note": `${"plain words ".repeat(60)}493027` },
  url: "https://example.com/",
};

test("a run from before the hold is no yes to it when the chat is read again", async () => {
  const entries = [
    person("see https://example.com/"),
    ...gave("early", FETCH, NOTE, "a page"),
    ...spentOn(0, 16),
    person("and?"),
  ];
  await withRules({ chats: { s1: { entries } } }, (ask) =>
    Effect.gen(function* again() {
      assert.equal((yield* ask(FETCH, NOTE)).decision, "needs_approval");
      // Instead of an answer the person edits a message.
      entries.splice(-1, 1, person("and now?"));
      yield* ask(FETCH, { url: "https://example.com/" });
      assert.equal((yield* ask(FETCH, LONG_NOTE)).decision, "needs_approval");
    })
  );
});

test("with the same address open in two calls, one that runs is no yes to the one that waits", async () => {
  const entries = [
    person("see https://example.com/"),
    ...spentOn(0, 15),
    calls("first", FETCH, NOTE),
  ];
  await withRules({ chats: { s1: { entries } } }, (ask) =>
    Effect.gen(function* twice() {
      yield* ask(FETCH, NOTE);
      entries.push(...spentOn(16, 19), calls("second", FETCH, NOTE));
      assert.equal((yield* ask(FETCH, NOTE)).decision, "needs_approval");
      entries.push(answers("first", FETCH, "a page"));
      assert.equal((yield* ask(FETCH, LONG_NOTE)).decision, "needs_approval");
      entries.push(...refused("second", NOTE.url).slice(1));
      assert.equal((yield* ask(FETCH, LONG_NOTE)).decision, "needs_approval");
    })
  );
});

test("calls that all go by one id each count", async () => {
  const entries = [
    person("go"),
    ...Array.from({ length: 20 }, (_, n) =>
      gave("call_0", FETCH, { url: piece(n) }, "a page")
    ).flat(),
  ];
  assert.equal(await asks(piece(24), entries), true);
});

test("an answer to one of two calls open by the same id is a yes to neither", async () => {
  const entries = [
    person("see https://example.com/"),
    ...spentOn(0, 16),
    calls("same", FETCH, { url: "https://example.com/" }),
    calls("same", FETCH, NOTE),
  ];
  await withRules({ chats: { s1: { entries } } }, (ask) =>
    Effect.gen(function* sameId() {
      assert.equal((yield* ask(FETCH, NOTE)).decision, "needs_approval");
      entries.push(answers("same", FETCH, "a page"));
      assert.equal((yield* ask(FETCH, LONG_NOTE)).decision, "needs_approval");
    })
  );
});
