import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Effect, Layer, Predicate, Schema } from "effect";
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
import * as contracts from "../src/contracts.ts";
import {
  accountsLink,
  accountsList,
  attachmentsGet,
  backupsCreate,
  chatsGet,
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
  describeAdmins,
  describeCreate,
  describeForward,
  describeLocation,
  describeMembers,
  describeProfile,
  describeRemove,
  describeReport,
  describeSend,
  describeStory,
  describeUpdate,
  react,
  edit,
  remove,
} from "../src/contracts.ts";
import { getObject, putObject } from "../src/files.ts";
import { functions } from "../src/functions.ts";
import { ROUTE_LEAD } from "../src/model.ts";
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
  return {
    ...base,
    participants: [me, { id: "ada", name: "Ada", phone: "+41790000001" }],
    title: "Ada",
  };
};

const done = () => ({ done: true as const });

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
    implement(
      b.attachment,
      seen(b.attachment.id, (input: { attachment: string }) => ({
        attachment: input.attachment,
        base64: "AQIDBA==",
        mime_type: "image/jpeg",
        size_bytes: 4,
      }))
    ),
    implement(
      b.start,
      seen(b.start.id, () => ({ chat: "new-chat", created: true }))
    ),
    implement(
      b.create,
      seen(b.create.id, () => ({ chat: "new-group" }))
    ),
    implement(b.edit, seen(b.edit.id, done)),
    implement(b.delete, seen(b.delete.id, done)),
    implement(b.react, seen(b.react.id, done)),
    implement(b.members, seen(b.members.id, done)),
    implement(b.admins, seen(b.admins.id, done)),
    implement(b.leave, seen(b.leave.id, done)),
    implement(b.pin, seen(b.pin.id, done)),
    implement(b.poll, seen(b.poll.id, done)),
    implement(b.call, seen(b.call.id, done)),
    implement(b.location, seen(b.location.id, done)),
    implement(b.report, seen(b.report.id, done)),
    implement(b.forward, seen(b.forward.id, done)),
    implement(b.markRead, seen(b.markRead.id, done)),
    implement(b.typing, seen(b.typing.id, done)),
    implement(b.profile, seen(b.profile.id, done)),
    implement(b.story, seen(b.story.id, done)),
  ] as const;
};

/** iii's storage worker, standing in: objects by bucket and key, base64. */
const stored = new Map<string, string>();
const storage = [
  implement(getObject, ({ bucket, key }) =>
    Effect.succeed({ body_base64: stored.get(`${bucket}/${key}`) ?? "" })
  ),
  implement(putObject, ({ body_base64, bucket, key }) => {
    stored.set(`${bucket}/${key}`, body_base64);
    return Effect.succeed({});
  }),
] as const;
stored.set("messages/photos/a.png", "AQID");
stored.set("private/secret.png", "AQID");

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
    ...storage,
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
        bucket: "messages",
        fileBuckets: ["messages"],
        mostFileMegabytes: 10,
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

/** What a write in the stand-in's chat with Ada shows, as messages::chats::get gives it. */
const ada = {
  chat: "alpha:room",
  network: "WhatsApp",
  recipients: "Ada (+41790000001)",
  to: "Ada",
};
const ALONE = "nobody but the account";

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
      recipients: ALONE,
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
  const { result } = await run(call(markUnread, ada));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotSupported
  );
  assert.equal(result.failure.route, "not_possible");
});

await test("an id without its backend is BadId; a backend that is not running is NoSuchBackend naming those that are", async () => {
  const bad = await run(
    call(send, { ...ada, chat: "!room:beeper.com", text: "x" })
  );
  assert.ok(
    bad.result._tag === "Failure" && bad.result.failure instanceof BadId
  );
  const missing = await run(
    call(send, { ...ada, chat: "delta:room", text: "x" })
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
  const wrongPerson = await run(call(send, { ...ada, text: "x", to: "Grace" }));
  assert.ok(
    wrongPerson.result._tag === "Failure" &&
      wrongPerson.result.failure instanceof NotWhatWasShown
  );
  assert.equal(wrongPerson.result.failure.field, "to");
  const wrongNetwork = await run(
    call(send, { ...ada, network: "Signal", text: "x" })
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
    recipients: ALONE,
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

const toAda = { ...ada, text: "hello" };

/** A file in the storage stand-in, as a write names it. */
const photo = {
  file: { bucket: "messages", key: "photos/a.png" },
  file_name: "a.png",
  mime_type: "image/png",
  size_bytes: 3,
};

/** A chat named as the person's own, as a write shows it. */
const named = (id: string, recipients = ALONE) => ({
  chat: id,
  network: "WhatsApp",
  recipients,
  to: "Notes",
});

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
  const blocking = {
    account: "alpha:acc",
    blocked: true,
    network: "WhatsApp",
    person: { id: "ada", name: "Ada" },
  };
  // The name matches, so the block gets as far as the person's approval.
  const blocked = await run(
    call(peopleBlock, blocking, fromSession),
    asHarness
  );
  assert.equal(reasonOf(blocked.result), "not_allowed");
  const wrong = await run(
    call(peopleBlock, { ...blocking, person: { id: "ada", name: "Grace" } }),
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
  gate.allow(peopleBlock, blocking, "s_1");
  const approved = await run(
    call(peopleBlock, blocking, fromSession),
    asHarness
  );
  assert.ok(approved.result._tag === "Success");
  assert.equal(reached("::people::block"), 1);
});

/** A send to a chat that only looks like the person's own: it needs the approval like any other. */
const lookalike = async (
  chatId: string,
  to: string,
  recipients: string,
  how: string
) => {
  await test(`a chat that only looks like the person's own needs the approval: ${how}`, async () => {
    gate.clear();
    const { result } = await run(
      call(
        send,
        { chat: chatId, network: "WhatsApp", recipients, text: "x", to },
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
  "a group of 0 besides the account",
  "a group whose new member the backend has not seen yet"
);
await lookalike(
  "alpha:puppets",
  "Notes",
  ALONE,
  "a chat whose bridge marks another identity as the account itself"
);
await lookalike(
  "alpha:channel",
  "Announcements",
  "a group of 0 besides the account",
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
    call(
      send,
      { ...named("alpha:self-grown", "Ada (ada)"), text: "x" },
      fromSession
    ),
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
        attachment: photo,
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

await test("the describe line says what a held write would do and who receives it, from its arguments alone", async () => {
  const account = { account: "alpha:acc", network: "WhatsApp" };
  const lines = await run(
    Effect.all([
      call(describeSend, { arguments: toAda }),
      call(describeSend, {
        arguments: {
          ...toAda,
          attachment: photo,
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
          ...account,
          people: [{ id: "ada", name: "Ada" }],
          text: "welcome",
          title: "Dinner",
        },
      }),
      call(describeStory, {
        arguments: {
          ...account,
          attachment: { ...photo, size_bytes: 2_400_000 },
        },
      }),
      call(describeProfile, {
        arguments: { ...account, photo: { ...photo, size_bytes: 12_345 } },
      }),
      call(describeLocation, {
        arguments: { ...ada, latitude: 47.3779, longitude: 8.5403, name: "HB" },
      }),
      call(describeAdmins, {
        arguments: { ...ada, add: [{ id: "ada", name: "Ada" }] },
      }),
      call(describeReport, { arguments: { ...ada, message: "m1" } }),
      call(describeForward, {
        arguments: { ...ada, from_chat: "alpha:other", message: "m1" },
      }),
    ])
  );
  assert.ok(lines.result._tag === "Success", JSON.stringify(lines.result));
  const inAda =
    "in chat alpha:room (Ada, WhatsApp, seen by Ada (+41790000001))";
  assert.deepEqual(
    lines.result.success.map((each) => each.summary),
    [
      `Send "hello", ${inAda}`,
      `Send the file "a.png" (image/png, 3 bytes), captioned "look\\nhere", replying to message m1, ${inAda}`,
      `Delete message m1 ${inAda}, for everyone`,
      'Change the chat alpha:room (Ada, WhatsApp, seen by Ada (+41790000001)): name "Dinner", messages no longer disappear',
      `Add Grace (grace), remove nobody ${inAda}`,
      'Create the group "Dinner" with Ada (ada) as account alpha:acc on WhatsApp, sending "welcome"',
      'Post a story as account alpha:acc on WhatsApp: the file "a.png" (image/png, 2.4 MB)',
      'Change the profile as account alpha:acc on WhatsApp: a new photo, the file "a.png" (image/png, 12.3 kB)',
      `Share the location 47.3779, 8.5403 ("HB") ${inAda}`,
      `Make Ada (ada) admins, and nobody plain members again, ${inAda}`,
      `Report message m1 to WhatsApp's moderators, ${inAda}`,
      "Forward message m1 of chat alpha:other to chat alpha:room (Ada, WhatsApp, seen by Ada (+41790000001))",
    ]
  );
  assert.deepEqual(asked, []);
});

/** One write others see, with exactly the input a person would allow. */
interface WriteCase {
  readonly allow: () => void;
  readonly id: string;
  readonly what: string;
  readonly write: Effect.Effect<unknown, unknown, IIIWorker>;
}
const writeCase = <I>(
  what: string,
  spec: FunctionSpec<I, unknown, unknown>,
  input: I
): WriteCase => ({
  allow: () => {
    gate.allow(spec, input, "s_1");
  },
  id: spec.id,
  what,
  write: call(spec, input, fromSession),
});
const asAda = { account: "alpha:acc", network: "WhatsApp" };
const adaNamed = { id: "ada", name: "Ada" };
const sending: readonly WriteCase[] = [
  writeCase("a text", send, toAda),
  writeCase("a file from storage", send, { ...ada, attachment: photo }),
  writeCase("an edit", edit, { ...ada, message: "m1", text: "hi" }),
  writeCase("an unsend", remove, { ...ada, message: "m1" }),
  writeCase("a reaction", react, { ...ada, message: "m1", reaction: "👍" }),
  writeCase("a member added", chatsMembers, { ...ada, add: [adaNamed] }),
  writeCase("an admin made", contracts.chatsAdmins, {
    ...ada,
    add: [adaNamed],
  }),
  writeCase("leaving", chatsLeave, ada),
  writeCase("a pin", pin, { ...ada, message: "m1", pinned: true }),
  writeCase("a poll", pollsCreate, {
    ...ada,
    choices: ["a", "b"],
    question: "?",
  }),
  writeCase("a call", callsStart, ada),
  writeCase("a location", contracts.locationsShare, {
    ...ada,
    latitude: 47.3779,
    longitude: 8.5403,
  }),
  writeCase("a report", contracts.report, { ...ada, message: "m1" }),
  writeCase("a forward", contracts.forward, {
    ...ada,
    from_chat: "alpha:other",
    message: "m1",
  }),
  writeCase("a group's new name", chatsUpdate, { ...ada, title: "Dinner" }),
  writeCase("a read receipt", markRead, ada),
  writeCase("typing", typing, { ...ada, typing: true }),
  writeCase("a new chat", contracts.chatsStart, {
    ...asAda,
    person: adaNamed,
    text: "hi",
  }),
  writeCase("a new group", contracts.chatsCreate, {
    ...asAda,
    people: [adaNamed],
    title: "Dinner",
  }),
  writeCase("a block", peopleBlock, {
    ...asAda,
    blocked: true,
    person: adaNamed,
  }),
  writeCase("a profile photo", profileUpdate, { ...asAda, photo }),
  writeCase("a story", contracts.storiesPost, {
    ...asAda,
    attachment: photo,
  }),
];

/** The ids of every hub contract marked as sending in the person's name. */
const markedSends = Object.values(contracts).flatMap((each) =>
  Predicate.hasProperty(each, "onBehalf") &&
  each.onBehalf === "sends" &&
  Predicate.hasProperty(each, "id") &&
  Predicate.isString(each.id)
    ? [each.id]
    : []
);

await test("the approval table covers every write marked as sending in the person's name", () => {
  assert.deepEqual(
    [...new Set(sending.map((each) => each.id))].toSorted(),
    markedSends.toSorted()
  );
});

// One test per write, each on its own stand-ins: node runs a file's tests one at a time.
await Promise.all(
  sending.map(async (each) => {
    await test(`${each.what} (${each.id}) runs only on the person's approval of exactly that call, once`, async () => {
      gate.clear();
      const backendId = each.id.replace("messages::", "messages-alpha::");
      const { result } = await run(
        Effect.gen(function* threeTimes() {
          const unapproved = yield* Effect.result(each.write);
          const writtenBefore = asked.filter(
            (one) => one.id === backendId
          ).length;
          each.allow();
          const approved = yield* Effect.result(each.write);
          const again = yield* Effect.result(each.write);
          return { again, approved, unapproved, writtenBefore };
        }),
        asHarness
      );
      assert.ok(result._tag === "Success");
      const { again, approved, unapproved, writtenBefore } = result.success;
      assert.equal(reasonOf(unapproved), "not_allowed");
      assert.equal(writtenBefore, 0);
      assert.ok(approved._tag === "Success", JSON.stringify(approved));
      assert.equal(reasonOf(again), "allow_used");
      // Reached once: by the approved call, never by the other two.
      assert.equal(asked.filter((one) => one.id === backendId).length, 1);
    });
  })
);

await test("messages::chats::get gives what a write in the chat shows, who receives it included", async () => {
  const direct = await run(call(chatsGet, { chat: "alpha:room" }));
  assert.ok(direct.result._tag === "Success");
  assert.deepEqual(direct.result.success.shown, {
    network: ada.network,
    recipients: ada.recipients,
    to: ada.to,
  });
  const own = await run(call(chatsGet, { chat: "alpha:self" }));
  assert.ok(own.result._tag === "Success");
  assert.equal(own.result.success.shown.recipients, ALONE);
});

await test("a write that shows another person of the same name, by handle, is refused, and nothing is sent", async () => {
  gate.clear();
  const otherAda = { ...toAda, recipients: "Ada (+41790000002)" };
  gate.allow(send, otherAda, "s_1");
  const { result } = await run(call(send, otherAda, fromSession), asHarness);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasShown
  );
  assert.equal(result.failure.field, "recipients");
  // Ids only in the message: no name or number reaches a wide event.
  assert.ok(!result.failure.message.includes("+4179"));
  assert.ok(!result.failure.message.includes("Ada"));
  // Refused before the approval is spent.
  assert.equal(gate.size, 1);
  assert.ok(wroteNothing());
});

await test("a file is read from storage and handed to the backend as bytes, with the name and type the call shows", async () => {
  gate.clear();
  const withFile = { ...ada, attachment: photo, text: "look" };
  gate.allow(send, withFile, "s_1");
  const { result } = await run(call(send, withFile, fromSession), asHarness);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    asked.find((each) => each.id === "messages-alpha::send")?.input,
    {
      attachment: {
        base64: "AQID",
        file_name: "a.png",
        mime_type: "image/png",
      },
      chat: "room",
      text: "look",
    }
  );
});

const badFiles = [
  {
    attachment: { ...photo, file: { bucket: "private", key: "secret.png" } },
    refused: Refused,
    what: "a file outside fileBuckets",
  },
  {
    attachment: { ...photo, size_bytes: 4 },
    refused: NotWhatWasShown,
    what: "a file not the size the call shows",
  },
] as const;
await Promise.all(
  badFiles.map(async (each) => {
    await test(`${each.what} is refused before the approval is spent, and nothing is sent`, async () => {
      gate.clear();
      const input = { ...ada, attachment: each.attachment };
      gate.allow(send, input, "s_1");
      const { result } = await run(call(send, input, fromSession), asHarness);
      assert.ok(
        result._tag === "Failure" && result.failure instanceof each.refused,
        JSON.stringify(result)
      );
      assert.equal(gate.size, 1);
      assert.ok(wroteNothing());
    });
  })
);

await test("an attachment is put into storage, and the answer says where, never its bytes", async () => {
  const { result } = await run(
    call(attachmentsGet, { attachment: "alpha:mxc://file" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const key = `attachments/${createHash("sha256").update("alpha:mxc://file").digest("hex")}`;
  assert.deepEqual(result.success, {
    attachment: "alpha:mxc://file",
    file: { bucket: "messages", key },
    mime_type: "image/jpeg",
    size_bytes: 4,
  });
  assert.equal(stored.get(`messages/${key}`), "AQIDBA==");
  // The backend is asked for no more than the hub moves (mostFileMegabytes).
  assert.deepEqual(asked, [
    {
      id: "messages-alpha::attachments::get",
      input: { attachment: "mxc://file", most_bytes: 10 * 1_048_576 },
    },
  ]);
});

const elsewhereCases = [
  {
    write: call(accountsLink, { backend: "alpha", network: "WhatsApp" }),
    what: "linking a network account",
  },
  {
    write: call(backupsCreate, { account: "alpha:acc" }),
    what: "backing up an account's chats",
  },
] as const;
await Promise.all(
  elsewhereCases.map(async (each) => {
    await test(`${each.what} is refused by the hub, naming the route that does it`, async () => {
      const { result } = await run(each.write);
      assert.ok(
        result._tag === "Failure" && result.failure instanceof NotSupported,
        JSON.stringify(result)
      );
      assert.equal(result.failure.route, "another_route");
      assert.ok(result.failure.reason.startsWith(ROUTE_LEAD.another_route));
      assert.deepEqual(asked, []);
    });
  })
);

await test("who receives a write goes unsaid only in the person's own chat: elsewhere leaving it out is refused, and nothing is sent", async () => {
  gate.clear();
  const { recipients: _recipients, ...unsaid } = toAda;
  const { result } = await run(call(send, unsaid, fromSession), asHarness);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasShown,
    JSON.stringify(result)
  );
  assert.equal(result.failure.field, "recipients");
  assert.ok(wroteNothing());
  const { recipients: _alone, ...own } = named("alpha:self");
  const mine = await run(call(send, { ...own, text: "a note" }), {
    caller: "notify",
  });
  assert.ok(mine.result._tag === "Success", JSON.stringify(mine.result));
  assert.equal(reached("::send"), 1);
});
