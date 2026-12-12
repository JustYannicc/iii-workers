import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import { RateLimiter } from "effect/persistence";
import type { WideEvent } from "evlog";
import {
  call,
  CallFailed,
  decide,
  guard,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { engineInfo, GateStandIn } from "person-approval/testing";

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
  NotRaised,
  NotSupported,
  NeedsPersonApproval,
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
  describeCreate,
  describeMembers,
  describeRemove,
  describeSend,
  describeUpdate,
  react,
  edit,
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
      seen(b.chats.id, (input: { cursor?: string }) => {
        const more = input.cursor === undefined && name === "alpha";
        const page = {
          chats: [
            chat(
              `${name}-chat`,
              name === "alpha" ? "2026-12-01" : "2026-12-02"
            ),
          ],
          has_more: more,
        };
        return more ? { ...page, older: "alpha-page-2" } : page;
      })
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
interface Rules {
  decision: "continue" | "hold";
  reason: string;
}
let rules: Rules = {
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

/** approval-gate with receipts, standing in: what a person allowed, call by call. */
const gate = new GateStandIn();

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  options: {
    /** The worker the engine names as the caller of the test's calls; none unless given. */
    readonly caller?: string;
    readonly guarded?: boolean;
    /** What the engine answers instead of running a function, by its id. */
    readonly engineFails?: Readonly<Record<string, string>>;
    readonly rules?: Rules;
  } = {}
) => {
  asked.length = 0;
  rules = options.rules ?? {
    decision: "continue",
    reason: "a standing rule allows every call",
  };
  const events: WideEvent[] = [];
  const failing = options.engineFails ?? {};
  const engine = {
    // The engine refusing a call, or losing its answer, as it reports either to the caller.
    intercept: (
      sent: { readonly functionId: string },
      proceed: Effect.Effect<unknown, CallFailed>
    ) => {
      const code = failing[sent.functionId];
      return code === undefined
        ? proceed
        : Effect.fail(
            new CallFailed({
              code,
              functionId: sent.functionId,
              message: `the engine answered ${code}`,
            })
          );
    },
    name: manifest.name,
    onEvent: (event: WideEvent) => {
      events.push(event);
    },
  };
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
    allowEverything,
    gate.consume,
    engineInfo(true)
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
      testLayer(
        options.caller === undefined
          ? engine
          : { ...engine, caller: { worker: options.caller } }
      )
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

const handed = {
  account: "acc",
  chat: "room",
  event_id: "new/room/m9",
  from_me: false,
  kind: "new",
  message_id: "m9",
  network: "WhatsApp",
  sent_at: "2026-12-01T11:00:00Z",
} as const;
const raisedEvents = (events: readonly WideEvent[]) =>
  events.filter((event) => event.action === "messages::on-message");

await test("a backend's event is raised as messages::on-message, the backend taken from the engine's name for the caller", async () => {
  const { events, result } = await run(call(deliver, { event: handed }), {
    caller: "messages-alpha",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.event_id, "alpha:new/room/m9");
  const fired = raisedEvents(events);
  assert.equal(fired.length, 1);
  assert.deepEqual(fired[0]?.messages, {
    backend: "alpha",
    kind: "new",
    network: "WhatsApp",
  });
  assert.ok(!JSON.stringify(events).includes("a private message"));
});

await test("a backend cannot hand over an event as another: the engine's name for the caller decides", async () => {
  const { result } = await run(call(deliver, { event: handed }), {
    caller: "messages-beta",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.event_id, "beta:new/room/m9");
});

/** A delivery from `options`' caller that must be refused with nothing raised. */
const refusedFrom = async (options: { readonly caller?: string }) => {
  const { events, result } = await run(
    call(deliver, { event: handed }),
    options
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Refused);
  assert.deepEqual(raisedEvents(events), []);
};

await test("an event from a caller the engine does not name, or that is no backend, is refused and nothing is raised", async () => {
  await refusedFrom({});
  await refusedFrom({ caller: "some-worker" });
  await refusedFrom({ caller: "messages" });
});

/** A delivery whose messages::on-message the engine answers with `code`. */
const notTaken = async (code: string, landed: "no" | "unknown") => {
  const { result } = await run(call(deliver, { event: handed }), {
    caller: "messages-alpha",
    engineFails: { "messages::on-message": code },
  });
  assert.ok(result._tag === "Failure" && result.failure instanceof NotRaised);
  assert.equal(result.failure.landed, landed);
  assert.equal(result.failure.event_id, "alpha:new/room/m9");
};

await test("an event the engine does not take fails the delivery, saying whether it may have landed", async () => {
  await notTaken("function_not_found", "no");
  await notTaken("FORBIDDEN", "no");
  await notTaken("TIMEOUT", "unknown");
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

const named = (id: string) => ({ chat: id, network: "WhatsApp", to: "Notes" });

// A call made as the agent harness releasing a call approval-gate held, in session s_1.
const asHarness = { caller: "harness" } as const;
const fromSession = { metadata: { __harness_session: "s_1" } };

const reasonOf = (result: { _tag: string; failure?: unknown }) =>
  result._tag === "Failure" && result.failure instanceof NeedsPersonApproval
    ? result.failure.reason
    : undefined;

/** How many calls of a backend function ending in `suffix` were made. */
const reached = (suffix: string) =>
  asked.filter((each) => each.id.endsWith(suffix)).length;

/** Whether the backends were only read: a chat, an account or a person looked up, nothing written. */
const wroteNothing = () =>
  asked.every(
    (each) =>
      each.id.endsWith("::chats::get") ||
      each.id.endsWith("::people::search") ||
      each.id.endsWith("::accounts::list")
  );

await test("a send to another person nobody approved is refused, and nothing is sent", async () => {
  gate.clear();
  const { result } = await run(call(send, toAda, fromSession), asHarness);
  assert.equal(reasonOf(result), "not_allowed", JSON.stringify(result));
  assert.ok(wroteNothing());
});

await test("the person's approval of exactly that send lets it through once; the same call again is refused", async () => {
  gate.clear();
  gate.allow(send, toAda, "s_1");
  const first = await run(call(send, toAda, fromSession), asHarness);
  assert.ok(first.result._tag === "Success", JSON.stringify(first.result));
  assert.equal(reached("::send"), 1);
  const again = await run(call(send, toAda, fromSession), asHarness);
  assert.equal(reasonOf(again.result), "allow_used");
  assert.ok(wroteNothing());
});

await test("an approval of other words does not let a changed send through", async () => {
  gate.clear();
  gate.allow(send, toAda, "s_1");
  const { result } = await run(
    call(send, { ...toAda, text: "hello, and more" }, fromSession),
    asHarness
  );
  assert.equal(reasonOf(result), "arguments_changed");
  assert.ok(wroteNothing());
});

await test("a send not made by the harness is refused, even with its session stamp and an approval", async () => {
  gate.clear();
  gate.allow(send, toAda, "s_1");
  // Another worker by name, and a call the engine names no caller for.
  const callers = [
    { options: { caller: "some-worker" }, reason: "not_through_harness" },
    { options: {}, reason: "caller_unnamed" },
  ] as const;
  for (const { options, reason } of callers) {
    // oxlint-disable-next-line no-await-in-loop -- the runs share the stand-ins, so they run one at a time.
    const { result } = await run(call(send, toAda, fromSession), options);
    assert.equal(reasonOf(result), reason);
    assert.ok(wroteNothing());
  }
});

await test("a text longer than approval-gate's card shows is refused before the approval is spent, and nothing is sent", async () => {
  gate.clear();
  const long = { ...toAda, text: "a".repeat(257) };
  gate.allow(send, long, "s_1");
  const { result } = await run(call(send, long, fromSession), asHarness);
  assert.equal(reasonOf(result), "not_shown_in_full");
  assert.equal(gate.size, 1);
  assert.ok(wroteNothing());
});

await test("a plain text to the person's own chat needs no approval, from notify or the harness", async () => {
  gate.clear();
  for (const options of [{ caller: "notify" }, asHarness]) {
    // oxlint-disable-next-line no-await-in-loop -- the runs share the stand-ins, so they run one at a time.
    const { result } = await run(
      call(send, { ...named("alpha:self"), text: "a long note ".repeat(40) }),
      options
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(reached("::send"), 1);
  }
  assert.deepEqual(gate.asked, []);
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

await test("a person a write names must still be found under that id with that name", async () => {
  gate.clear();
  const ada = {
    account: "alpha:acc",
    blocked: true,
    network: "WhatsApp",
    person: { id: "ada", name: "Ada" },
  };
  // The name matches, so the block gets as far as the person's approval.
  const blocked = await run(call(peopleBlock, ada, fromSession), asHarness);
  assert.equal(reasonOf(blocked.result), "not_allowed");
  const wrong = await run(
    call(peopleBlock, { ...ada, person: { id: "ada", name: "Grace" } }),
    asHarness
  );
  assert.ok(
    wrong.result._tag === "Failure" &&
      wrong.result.failure instanceof NotWhatWasShown
  );
  assert.equal(wrong.result.failure.field, "person");
  // Names stay out of the message, which reaches wide events.
  assert.ok(!wrong.result.failure.message.includes("Grace"));
  assert.ok(wroteNothing());
  // With the person's approval of exactly that block, it is made.
  gate.allow(peopleBlock, ada, "s_1");
  const approved = await run(call(peopleBlock, ada, fromSession), asHarness);
  assert.ok(approved.result._tag === "Success");
  assert.equal(reached("::people::block"), 1);
});

/** A send to a chat that only looks like the person's own: it needs the approval like any other. */
const lookalike = async (chatId: string, to: string, how: string) => {
  await test(`a chat that only looks like the person's own needs the approval: ${how}`, async () => {
    gate.clear();
    const { result } = await run(
      call(
        send,
        { chat: chatId, network: "WhatsApp", text: "x", to },
        fromSession
      ),
      asHarness
    );
    assert.equal(reasonOf(result), "not_allowed");
    assert.ok(wroteNothing());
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
  const { result: own } = await run(call(chatsOwn, {}));
  assert.ok(own._tag === "Success");
  assert.deepEqual(
    own.success.chats
      .filter((each) => !each.chat.includes("-"))
      .map((each) => [each.chat, each.alone]),
    [
      ["alpha:self", true],
      ["beta:!self:beeper.com", true],
    ]
  );
});

await test("a named chat that gained a member needs the approval like any other", async () => {
  gate.clear();
  const { result } = await run(
    call(send, { ...named("alpha:self-grown"), text: "x" }, fromSession),
    asHarness
  );
  assert.equal(reasonOf(result), "not_allowed");
  assert.ok(wroteNothing());
});

await test("a named chat the backend cannot read is refused, and nothing is sent", async () => {
  const { result } = await run(
    call(send, { ...named("alpha:self-gone"), text: "x" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Refused);
  assert.ok(!asked.some((each) => each.id.endsWith("::send")));
});

await test("only a plain text reaches a named chat unapproved: a file, members, a poll or a call do not", async () => {
  gate.clear();
  const writes: Effect.Effect<unknown, unknown, IIIWorker>[] = [
    call(
      send,
      {
        ...named("alpha:self"),
        attachment: {
          base64: "AQID",
          file_name: "a.png",
          mime_type: "image/png",
        },
      },
      fromSession
    ),
    call(
      chatsMembers,
      { ...named("alpha:self"), add: [{ id: "ada", name: "Ada" }] },
      fromSession
    ),
    call(
      pollsCreate,
      { ...named("alpha:self"), choices: ["a", "b"], question: "?" },
      fromSession
    ),
    call(callsStart, named("alpha:self"), fromSession),
  ];
  for (const write of writes) {
    // oxlint-disable-next-line no-await-in-loop -- the runs share the stand-ins, so they run one at a time.
    const { result } = await run(write, asHarness);
    assert.equal(reasonOf(result), "not_allowed", JSON.stringify(result));
    assert.ok(wroteNothing());
  }
});

/**
 * A write others see, refused without the person's own allow: the gate held it and nobody
 * decided, or let it through by an allow rule, an "always allow" grant or mode full, none of which
 * leaves a receipt; and under a rules guard that lets every call through. Nothing is written.
 */
const refusedWithoutReceipt = async <I>(
  what: string,
  spec: FunctionSpec<I, unknown, unknown>,
  input: I
) => {
  await test(`${what} runs only on the person's approval: a hold, a rule, a grant or mode full is none`, async () => {
    for (const mode of ["hold", "allow_rule", "grant", "full"] as const) {
      gate.clear();
      gate.decide(
        mode,
        "s_1",
        spec.id,
        Schema.encodeSync(spec.json.input)(input)
      );
      // oxlint-disable-next-line no-await-in-loop -- the runs share the stand-ins, so they run one at a time.
      const { result } = await run(call(spec, input, fromSession), asHarness);
      assert.equal(
        reasonOf(result),
        "not_allowed",
        `${mode}: ${JSON.stringify(result)}`
      );
      assert.ok(wroteNothing(), mode);
    }
    const standing = await run(
      call(spec, input, {
        metadata: { __harness_session: "s_1", approved: true, mode: "full" },
      }),
      { ...asHarness, guarded: true }
    );
    assert.equal(reasonOf(standing.result), "not_allowed");
    assert.ok(wroteNothing());
  });
};

const ada = { chat: "alpha:room", network: "WhatsApp", to: "Ada" };
await refusedWithoutReceipt("a send", send, toAda);
await refusedWithoutReceipt("a group's new name", chatsUpdate, {
  ...ada,
  title: "Dinner",
});
await refusedWithoutReceipt(
  "marking read, which sends a receipt",
  markRead,
  ada
);
await refusedWithoutReceipt("leaving a group", chatsLeave, ada);
await refusedWithoutReceipt("typing", typing, { ...ada, typing: true });
await refusedWithoutReceipt("pinning a message", pin, {
  ...ada,
  message: "m1",
  pinned: true,
});
await refusedWithoutReceipt("an edit", edit, {
  ...ada,
  message: "m1",
  text: "hi",
});
await refusedWithoutReceipt("a reaction", react, {
  ...ada,
  message: "m1",
  reaction: "👍",
});
await refusedWithoutReceipt("blocking someone", peopleBlock, {
  account: "alpha:acc",
  blocked: true,
  network: "WhatsApp",
  person: { id: "ada", name: "Ada" },
});
await refusedWithoutReceipt("changing the profile", profileUpdate, {
  about: "hi",
  account: "alpha:acc",
  network: "WhatsApp",
});

await test("a group's new name, approved, is made once", async () => {
  gate.clear();
  const rename = { ...ada, title: "Dinner" };
  gate.allow(chatsUpdate, rename, "s_1");
  const { result } = await run(
    call(chatsUpdate, rename, fromSession),
    asHarness
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(reached("::chats::update"), 1);
});

await test("archiving or marking a chat unread changes only what the owner sees: no approval", async () => {
  gate.clear();
  const archived = await run(call(chatsUpdate, { ...ada, archived: true }));
  assert.ok(archived.result._tag === "Success");
  assert.equal(reached("::chats::update"), 1);
  // The stand-in backend cannot mark unread: reaching it is what shows nothing asked first.
  const unread = await run(call(markUnread, ada));
  assert.ok(
    unread.result._tag === "Failure" &&
      unread.result.failure instanceof NotSupported
  );
  assert.deepEqual(gate.asked, []);
});

await test("the describe line says what a held write would do, from its arguments alone", async () => {
  const lines = await run(
    Effect.all([
      call(describeSend, { arguments: toAda }),
      call(describeSend, {
        arguments: {
          ...toAda,
          attachment: {
            base64: "AQID",
            file_name: "a.png",
            mime_type: "image/png",
          },
          reply_to: "m1",
          text: "look\nhere",
        },
      }),
      call(describeRemove, { arguments: { ...ada, message: "m1" } }),
      call(describeUpdate, {
        arguments: { ...ada, disappearing_seconds: null, title: "Dinner" },
      }),
      call(describeMembers, {
        arguments: { ...ada, add: [{ id: "grace", name: "Grace" }] },
      }),
      call(describeCreate, {
        arguments: {
          account: "alpha:acc",
          network: "WhatsApp",
          people: [{ id: "ada", name: "Ada" }],
          text: "welcome",
          title: "Dinner",
        },
      }),
    ])
  );
  assert.ok(lines.result._tag === "Success", JSON.stringify(lines.result));
  assert.deepEqual(
    lines.result.success.map((each) => each.summary),
    [
      'Send "hello", with 0 attachments, in chat alpha:room (Ada, WhatsApp)',
      'Send "look\\nhere", with 1 attachment, replying to message m1, in chat alpha:room (Ada, WhatsApp)',
      "Delete message m1 in chat alpha:room (Ada, WhatsApp), for everyone",
      'Change the chat alpha:room (Ada, WhatsApp): name "Dinner", messages no longer disappear',
      "Add Grace (grace), remove nobody in chat alpha:room (Ada, WhatsApp)",
      'Create the group "Dinner" with Ada (ada) as account alpha:acc on WhatsApp, sending "welcome"',
    ]
  );
  assert.deepEqual(asked, []);
});
