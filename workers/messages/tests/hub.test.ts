import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { RateLimiter } from "effect/persistence";
import type { WideEvent } from "evlog";
import {
  call,
  CallFailed,
  CurrentInvocation,
  decide,
  guard,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { backendContracts } from "../src/backend.ts";
import { listFunctions } from "../src/backends.ts";
import {
  accountsList,
  chatsList,
  deliver,
  list,
  search,
  send,
  BadId,
  NoSuchBackend,
  NotSupported,
  AwaitingPersonAllow,
  callsStart,
  chatsLeave,
  chatsMembers,
  chatsOwn,
  chatsUpdate,
  markRead,
  markUnread,
  pin,
  pollsCreate,
  profileUpdate,
  Refused,
  typing,
  NotWhatWasShown,
  peopleBlock,
  TooFast,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import type { Chat, Message } from "../src/model.ts";
import { OwnChats } from "../src/own.ts";
import { settings } from "../src/settings.ts";

// Two stand-in backends, `alpha` and `beta`, served beside the hub, and the engine's function
// list naming them. What each was asked is kept, so a test can see the prefix was taken off.
const asked: { id: string; input: unknown }[] = [];
const listing = listFunctions;

const message = (id: string, sent_at: string): Message => ({
  account: "acc",
  attachments: [{ id: "mxc://file", kind: "image" }],
  chat: "room",
  from_me: false,
  id,
  kind: "text",
  reactions: [],
  sender: { id: "them", name: "Them" },
  sent_at,
  text: "a private message",
});
const chat = (id: string, last_activity: string): Chat => ({
  account: "acc",
  id,
  kind: "direct",
  last_activity,
  network: "WhatsApp",
  participant_count: 2,
  participants: [],
  title: id,
  unread_count: 0,
});

const me = { id: "me", is_self: true, name: "Me" };
/**
 * What the stand-in backends say a chat is. Ids that say self are the person's own; the
 * lookalikes look like it too, each the way a backend can mislead: a group whose new member
 * the backend has not seen, a bridge that marks another identity as the account itself, a
 * channel that counts only its owner.
 */
const chatAt = (id: string): Chat => {
  const base = chat(id, "2026-12-01");
  if (id.includes("self-grown")) {
    const ada = { id: "ada", name: "Ada" };
    return {
      ...base,
      participant_count: 2,
      participants: [me, ada],
      title: "Notes",
    };
  }
  if (id.includes("self")) {
    return {
      ...base,
      participant_count: 1,
      participants: [me],
      title: "Notes",
    };
  }
  if (id.includes("unsynced-group")) {
    return {
      ...base,
      kind: "group",
      participant_count: 1,
      participants: [me],
      title: "Family",
    };
  }
  if (id.includes("puppets")) {
    const other = { id: "other", is_self: true, name: "Me" };
    return {
      ...base,
      participant_count: 2,
      participants: [me, other],
      title: "Notes",
    };
  }
  if (id.includes("channel")) {
    return {
      ...base,
      kind: "group",
      participant_count: 1,
      participants: [me],
      title: "Announcements",
    };
  }
  return { ...base, title: "Ada" };
};

const backend = (name: string, failing = false) => {
  const b = backendContracts(name);
  // A failing backend answers nothing: each of its functions dies, as an engine reports a crash.
  const seen =
    <I, O>(id: string, output: (input: I) => O) =>
    (input: I) => {
      asked.push({ id, input });
      return failing ? Effect.die("down") : Effect.succeed(output(input));
    };
  return [
    implement(b.accounts, () =>
      failing
        ? Effect.die("down")
        : Effect.succeed({
            accounts: [
              {
                backend: name,
                id: "acc",
                network: "WhatsApp",
                status: "connected" as const,
              },
            ],
          })
    ),
    implement(
      b.chats,
      seen(b.chats.id, (input: { cursor?: string }) => ({
        chats: [
          chat(`${name}-chat`, name === "alpha" ? "2026-12-01" : "2026-12-02"),
        ],
        has_more: input.cursor === undefined && name === "alpha",
        ...(input.cursor === undefined && name === "alpha"
          ? { older: "alpha-page-2" }
          : {}),
      }))
    ),
    implement(b.chat, (input: { chat: string }) => {
      asked.push({ id: b.chat.id, input });
      // A named chat the backend cannot find.
      return input.chat.includes("self-gone")
        ? Effect.fail(
            new Refused({ backend: name, reason: "no such chat", status: 404 })
          )
        : Effect.succeed({ chat: chatAt(input.chat) });
    }),
    implement(
      b.people,
      seen(b.people.id, () => ({
        people: [{ id: "ada", name: "Ada" }],
      }))
    ),
    implement(
      b.block,
      seen(b.block.id, () => ({ done: true as const }))
    ),
    implement(
      b.list,
      seen(b.list.id, () => ({
        has_more: false,
        messages: [message("m1", "2026-12-01T10:00:00Z")],
      }))
    ),
    implement(
      b.send,
      seen(b.send.id, (input: { chat: string }) => ({
        chat: input.chat,
        message: "pending-1",
      }))
    ),
    implement(b.markUnread, () =>
      Effect.fail(
        new NotSupported({
          backend: name,
          operation: "chats::mark-unread",
          reason: "no unread mark here",
          route: "not_possible",
        })
      )
    ),
    implement(
      b.update,
      seen(b.update.id, () => ({ done: true as const }))
    ),
    implement(
      b.search,
      seen(b.search.id, () => ({ has_more: false, messages: [] }))
    ),
  ] as const;
};

/**
 * The rules, standing in: by default a standing rule that lets every call through, as permissive
 * as rules get; a test may have them hold the call instead.
 */
let rules: { decision: "continue" | "hold"; reason: string } = {
  decision: "continue",
  reason: "a standing rule allows every call",
};
const allowEverything = implement(decide, () =>
  Effect.succeed({
    decision: rules.decision,
    evaluated: [`stand-in:${rules.decision}`],
    reason: rules.reason,
    rule: "stand-in",
  })
);

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  options: {
    readonly guarded?: boolean;
    readonly rules?: { decision: "continue" | "hold"; reason: string };
  } = {}
) => {
  asked.length = 0;
  rules = options.rules ?? {
    decision: "continue",
    reason: "a standing rule allows every call",
  };
  const events: WideEvent[] = [];
  const served = serve(
    ...functions,
    ...backend("alpha"),
    ...backend("beta"),
    ...backend("gamma", true),
    implement(listing, () =>
      Effect.succeed({
        functions: ["alpha", "beta", "gamma"].map((name) => ({
          function_id: `messages-${name}::accounts::list`,
        })),
      })
    ),
    allowEverything
  );
  const worker = (
    options.guarded === true ? served.pipe(Layer.provide(guard())) : served
  ).pipe(
    // The chats named as the person's own, as the hub's environment would give them.
    Layer.provide(
      Layer.succeed(OwnChats, [
        "alpha:self",
        "beta:!self:beeper.com",
        "alpha:self-grown",
        "alpha:self-gone",
      ])
    ),
    Layer.provide(
      RateLimiter.layer.pipe(Layer.provide(RateLimiter.layerStoreMemory))
    ),
    Layer.provide(
      settings.of({
        backendSeconds: 5,
        sendsPerHour: 60,
        sendsPerMinute: 2,
      })
    ),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, result };
};

await test("lists every backend's accounts with the backend on each id, and says which could not answer", async () => {
  const { result } = await run(call(accountsList, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.accounts.map((each) => each.id),
    ["alpha:acc", "beta:acc"]
  );
  assert.deepEqual(
    result.success.unanswered.map((each) => each.backend),
    ["gamma"]
  );
});

await test("merges chats newest first, and a joined cursor asks only the backend with more, with its own cursor", async () => {
  const first = await run(call(chatsList, {}));
  assert.ok(first.result._tag === "Success");
  assert.deepEqual(
    first.result.success.chats.map((each) => each.id),
    ["beta:beta-chat", "alpha:alpha-chat"]
  );
  const { older } = first.result.success;
  assert.ok(older !== undefined);
  const second = await run(call(chatsList, { cursor: older }));
  assert.ok(second.result._tag === "Success");
  assert.deepEqual(
    first.result.success.unanswered.map((each) => each.backend),
    ["gamma"]
  );
  // beta had nothing more and gamma did not answer: only alpha is asked, with its own cursor.
  assert.deepEqual(asked, [
    { id: "messages-alpha::chats::list", input: { cursor: "alpha-page-2" } },
  ]);
  // alpha has nothing more before its second page, so paging back ends.
  assert.equal(second.result.success.has_more, false);
  assert.equal(second.result.success.older, undefined);
});

await test("a backend that did not answer is named with the cursor that asks it again; it does not keep has_more true", async () => {
  const { result } = await run(call(chatsList, { account: "gamma:acc" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.has_more, false);
  assert.deepEqual(
    result.success.unanswered.map((each) => each.backend),
    ["gamma"]
  );
});

await test("sends through the chat's backend with the network's id, and keeps the text off the wide event", async () => {
  const { events, result } = await run(
    call(send, {
      chat: "beta:!self:beeper.com",
      network: "whatsapp",
      text: "a private message",
      to: "notes",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    chat: "beta:!self:beeper.com",
    message: "pending-1",
  });
  // The chat is looked up first to check what the call shows; what was only shown is not sent.
  assert.deepEqual(asked, [
    { id: "messages-beta::chats::get", input: { chat: "!self:beeper.com" } },
    {
      id: "messages-beta::send",
      input: { chat: "!self:beeper.com", text: "a private message" },
    },
  ]);
  assert.ok(!JSON.stringify(events).includes("a private message"));
});

await test("puts the backend on a message's chat, account and attachments", async () => {
  const { result } = await run(call(list, { chat: "alpha:room" }));
  assert.ok(result._tag === "Success");
  const [first] = result.success.messages;
  assert.equal(first?.chat, "alpha:room");
  assert.equal(first?.account, "alpha:acc");
  assert.equal(first?.attachments[0]?.id, "alpha:mxc://file");
});

await test("a backend's NotSupported reaches the caller typed", async () => {
  const { result } = await run(
    call(markUnread, { chat: "alpha:room", network: "WhatsApp", to: "Ada" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotSupported
  );
  assert.equal(result.failure.route, "not_possible");
});

await test("an id without its backend is BadId; a backend that is not running is NoSuchBackend naming those that are", async () => {
  const bad = await run(
    call(send, {
      chat: "!room:beeper.com",
      network: "WhatsApp",
      text: "x",
      to: "Ada",
    })
  );
  assert.ok(
    bad.result._tag === "Failure" && bad.result.failure instanceof BadId
  );
  const missing = await run(
    call(send, {
      chat: "delta:room",
      network: "WhatsApp",
      text: "x",
      to: "Ada",
    })
  );
  assert.ok(
    missing.result._tag === "Failure" &&
      missing.result.failure instanceof NoSuchBackend
  );
  assert.deepEqual(missing.result.failure.running, ["alpha", "beta", "gamma"]);
});

await test("a chat and an account of different backends is BadId, before any backend is asked", async () => {
  const { result } = await run(
    call(search, { account: "alpha:acc", chat: "beta:room" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof BadId);
  assert.deepEqual(asked, []);
});

await test("a delivered event reaches messages::on-message with the backend on its ids", async () => {
  const { events, result } = await run(
    call(deliver, {
      backend: "alpha",
      events: [
        {
          account: "acc",
          chat: "room",
          kind: "new",
          message: message("m9", "2026-12-01T11:00:00Z"),
          message_id: "m9",
          network: "WhatsApp",
        },
      ],
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.delivered, 1);
  const fired = events.find((event) => event.action === "messages::on-message");
  assert.deepEqual(fired?.messages, {
    backend: "alpha",
    kind: "new",
    network: "WhatsApp",
  });
  assert.ok(!JSON.stringify(events).includes("a private message"));
});

await test("a cursor given out for another call is BadId, never passed to a backend as its own", async () => {
  const first = await run(call(chatsList, {}));
  assert.ok(
    first.result._tag === "Success" && first.result.success.older !== undefined
  );
  const { result } = await run(
    call(chatsList, { account: "beta:acc", cursor: first.result.success.older })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof BadId);
  assert.deepEqual(asked, []);
});

await test("a write that shows another recipient or network than the chat's is refused, and nothing is sent", async () => {
  const wrongPerson = await run(
    call(send, {
      chat: "alpha:room",
      network: "WhatsApp",
      text: "x",
      to: "Grace",
    })
  );
  assert.ok(
    wrongPerson.result._tag === "Failure" &&
      wrongPerson.result.failure instanceof NotWhatWasShown
  );
  assert.equal(wrongPerson.result.failure.field, "to");
  const wrongNetwork = await run(
    call(send, { chat: "alpha:room", network: "Signal", text: "x", to: "Ada" })
  );
  assert.ok(
    wrongNetwork.result._tag === "Failure" &&
      wrongNetwork.result.failure instanceof NotWhatWasShown
  );
  assert.ok(!asked.some((each) => each.id.endsWith("::send")));
});

await test("writes to people keep a person's pace, whoever calls: the third in a minute is TooFast", async () => {
  const one = call(send, {
    chat: "alpha:self",
    network: "WhatsApp",
    text: "x",
    to: "Notes",
  });
  const { result } = await run(
    Effect.gen(function* three() {
      yield* one;
      yield* one;
      return yield* one;
    })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof TooFast);
  assert.equal(result.failure.network, "WhatsApp");
  assert.equal(asked.filter((each) => each.id.endsWith("::send")).length, 2);
});

const toAda = {
  chat: "alpha:room",
  network: "WhatsApp",
  text: "hello",
  to: "Ada",
};

await test("a send to another person is refused until a person's allow is recorded, and nothing is sent", async () => {
  const { result } = await run(call(send, toAda));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AwaitingPersonAllow
  );
  assert.equal(result.failure.to, "Ada");
  assert.ok(!asked.some((each) => each.id.endsWith("::send")));
});

await test("a standing rule that allows everything does not let a send to another person through", async () => {
  const { result } = await run(call(send, toAda), { guarded: true });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AwaitingPersonAllow
  );
  assert.ok(!asked.some((each) => each.id.endsWith("::send")));
});

await test("a call the rules hold for a person is refused, and nothing is sent", async () => {
  const { result } = await run(call(send, toAda), {
    guarded: true,
    rules: { decision: "hold", reason: "a person has to decide" },
  });
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "held");
  assert.ok(!asked.some((each) => each.id.endsWith("::send")));
});

await test("a call the gate held and a person then let through, with nothing recorded, is refused all the same", async () => {
  const { result } = await run(
    call(send, toAda, { metadata: { __harness_session: "s1" } }),
    {
      guarded: true,
      rules: {
        decision: "continue",
        reason: "approval-gate held it and a person let it through",
      },
    }
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AwaitingPersonAllow
  );
  assert.ok(!asked.some((each) => each.id.endsWith("::send")));
});

await test("a call that says it was approved, or comes from a permissive mode, is refused all the same", async () => {
  const { result } = await run(
    call(send, toAda, {
      metadata: {
        __harness_session: "s1",
        approved: true,
        mode: "full-access",
      },
    }),
    { guarded: true }
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AwaitingPersonAllow
  );
  assert.ok(!asked.some((each) => each.id.endsWith("::send")));
});

await test("a person a write names must still be found under that id with that name", async () => {
  const blocked = await run(
    call(peopleBlock, {
      account: "alpha:acc",
      blocked: true,
      network: "WhatsApp",
      person: { id: "ada", name: "Ada" },
    })
  );
  // The name matches, so the block gets as far as the person's allow.
  assert.ok(
    blocked.result._tag === "Failure" &&
      blocked.result.failure instanceof AwaitingPersonAllow
  );
  const wrong = await run(
    call(peopleBlock, {
      account: "alpha:acc",
      blocked: true,
      network: "WhatsApp",
      person: { id: "ada", name: "Grace" },
    })
  );
  assert.ok(
    wrong.result._tag === "Failure" &&
      wrong.result.failure instanceof NotWhatWasShown
  );
  assert.equal(wrong.result.failure.field, "person");
  // Names stay out of the message, which reaches wide events.
  assert.ok(!wrong.result.failure.message.includes("Grace"));
  assert.ok(!asked.some((each) => each.id.endsWith("::people::block")));
});

/** A send to a chat that only looks like the person's own: refused, and nothing sent. */
const lookalike = async (chatId: string, to: string, how: string) => {
  await test(`a chat that only looks like the person's own is refused: ${how}`, async () => {
    const { result } = await run(
      call(send, { chat: chatId, network: "WhatsApp", text: "x", to })
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof AwaitingPersonAllow
    );
    assert.ok(!asked.some((each) => each.id.endsWith("::send")));
  });
};

await lookalike(
  "alpha:unsynced-group",
  "Family",
  "a group whose new member the backend has not seen yet"
);
await lookalike(
  "alpha:puppets",
  "Notes",
  "a chat whose bridge marks another identity as the account itself"
);
await lookalike(
  "alpha:channel",
  "Announcements",
  "a channel that counts only its owner"
);

await test("the chats the person named are what messages::chats::own lists", async () => {
  const { result: named } = await run(call(chatsOwn, {}));
  assert.ok(named._tag === "Success");
  assert.deepEqual(
    named.success.chats
      .filter((each) => !each.chat.includes("-"))
      .map((each) => [each.chat, each.alone]),
    [
      ["alpha:self", true],
      ["beta:!self:beeper.com", true],
    ]
  );
});

const named = (id: string) => ({ chat: id, network: "WhatsApp", to: "Notes" });

await test("a named chat that gained a member is refused like any other", async () => {
  const { result } = await run(
    call(send, { ...named("alpha:self-grown"), text: "x" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AwaitingPersonAllow
  );
  assert.ok(!asked.some((each) => each.id.endsWith("::send")));
});

await test("a named chat the backend cannot read is refused, and nothing is sent", async () => {
  const { result } = await run(
    call(send, { ...named("alpha:self-gone"), text: "x" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Refused);
  assert.ok(!asked.some((each) => each.id.endsWith("::send")));
});

await test("only a plain text reaches a named chat without an allow: a file, members, a poll or a call do not", async () => {
  const file = await run(
    call(send, {
      ...named("alpha:self"),
      attachment: {
        base64: "AQID",
        file_name: "a.png",
        mime_type: "image/png",
      },
    })
  );
  assert.ok(
    file.result._tag === "Failure" &&
      file.result.failure instanceof AwaitingPersonAllow
  );
  const members = await run(
    call(chatsMembers, {
      ...named("alpha:self"),
      add: [{ id: "ada", name: "Ada" }],
    })
  );
  assert.ok(
    members.result._tag === "Failure" &&
      members.result.failure instanceof AwaitingPersonAllow
  );
  const poll = await run(
    call(pollsCreate, {
      ...named("alpha:self"),
      choices: ["a", "b"],
      question: "?",
    })
  );
  assert.ok(
    poll.result._tag === "Failure" &&
      poll.result.failure instanceof AwaitingPersonAllow
  );
  const ring = await run(call(callsStart, named("alpha:self")));
  assert.ok(
    ring.result._tag === "Failure" &&
      ring.result.failure instanceof AwaitingPersonAllow
  );
});

/**
 * A write others see, refused three ways: under a hold alone (the gate held it, a person let it
 * through, nothing recorded), under a standing allow-everything rule, and marked approved in a
 * permissive mode. Nothing reaches the backend in any of them.
 */
const refusedThreeWays = async <A, E>(
  what: string,
  write: Effect.Effect<A, E, IIIWorker>
) => {
  await test(`${what} waits on a person's allow under a hold, a standing rule and a permissive mode`, async () => {
    const held = await run(write, {
      guarded: true,
      rules: {
        decision: "continue",
        reason: "approval-gate held it and a person let it through",
      },
    });
    assert.ok(
      held.result._tag === "Failure" &&
        held.result.failure instanceof AwaitingPersonAllow
    );
    const standing = await run(write, { guarded: true });
    assert.ok(
      standing.result._tag === "Failure" &&
        standing.result.failure instanceof AwaitingPersonAllow
    );
    const permissive = await run(
      write.pipe(
        Effect.provideService(CurrentInvocation, {
          caller: undefined,
          functionId: "harness::send",
          invocationId: "turn",
          metadata: { __harness_session: "s1", mode: "full-access" },
          within: undefined,
        })
      ),
      { guarded: true }
    );
    assert.ok(
      permissive.result._tag === "Failure" &&
        permissive.result.failure instanceof AwaitingPersonAllow
    );
    assert.ok(
      !asked.some(
        (each) =>
          !each.id.endsWith("::chats::get") &&
          !each.id.endsWith("::people::search") &&
          !each.id.endsWith("::accounts::list")
      )
    );
  });
};

const ada = { chat: "alpha:room", network: "WhatsApp", to: "Ada" };
await refusedThreeWays(
  "a group's new name",
  call(chatsUpdate, { ...ada, title: "Dinner" })
);
await refusedThreeWays(
  "marking read, which sends a receipt",
  call(markRead, ada)
);
await refusedThreeWays("leaving a group", call(chatsLeave, ada));
await refusedThreeWays("typing", call(typing, { ...ada, typing: true }));
await refusedThreeWays(
  "pinning a message",
  call(pin, { ...ada, message: "m1", pinned: true })
);
await refusedThreeWays(
  "blocking someone",
  call(peopleBlock, {
    account: "alpha:acc",
    blocked: true,
    network: "WhatsApp",
    person: { id: "ada", name: "Ada" },
  })
);
await refusedThreeWays(
  "changing the profile",
  call(profileUpdate, {
    about: "hi",
    account: "alpha:acc",
    network: "WhatsApp",
  })
);

await test("archiving a chat changes only what the owner sees: approval alone", async () => {
  const { result } = await run(call(chatsUpdate, { ...ada, archived: true }));
  assert.ok(result._tag === "Success");
  assert.ok(asked.some((each) => each.id.endsWith("::chats::update")));
});
