import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect, Layer, Option, Predicate, Schema } from "effect";
import { RateLimiter } from "effect/persistence";
import type { WideEvent } from "evlog";
import {
  call,
  CallFailed,
  decide,
  defineFunction,
  eventText,
  guard,
  implement,
  neverLanded,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker, Recognition } from "iii-effect";
import * as RateLimiterStore from "iii-effect-adapters/rate-limiter-store";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import {
  deleteObject,
  getObject,
  headObject,
  listObjects,
  putObject,
} from "iii-effect-adapters/storage";
import type { FunctionSpec } from "iii-effect/contract";
import { stateKeys } from "iii-effect/state";
import { engineInfo, GateStandIn } from "person-approval/testing";
import type { Mode } from "person-approval/testing";
import { onTestFinished, test } from "vitest";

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
  BackendUnavailable,
  BadId,
  NoSuchBackend,
  OutcomeUnknown,
  NotRaised,
  NotSupported,
  NeedsPersonApproval,
  NoOwnChat,
  notesSend,
  callsStart,
  chatsLeave,
  chatsMembers,
  chatsArrange,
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
import { Buckets } from "../src/environment.ts";
import type { FileBuckets } from "../src/environment.ts";
import { functions } from "../src/functions.ts";
import { historyLayer, historyReady } from "../src/history-state.ts";
import { ROUTE_LEAD } from "../src/model.ts";
import type { Chat, Message, Person } from "../src/model.ts";
import { knownLayer } from "../src/networks.ts";
import { notCarried } from "../src/not-carried.ts";
import { OwnChats } from "../src/own.ts";
import { recipientsOf } from "../src/recipients.ts";
import { settings } from "../src/settings.ts";
import { sweep } from "../src/sweep.ts";
import { asBuiltFunctions } from "./support/as-built.ts";
import { postgresInMemory } from "./support/postgres.ts";

// Two stand-in backends, `alpha` and `beta`, served beside the hub, and the engine's function
// list naming them. What each was asked is kept, so a test can see the prefix was taken off.
const asked: { id: string; input: unknown }[] = [];
const listing = listFunctions;

/** When the message a backend is asked for alone was sent: a moment ago, so that it can be changed. */
const MINE_AT = new Date(
  (Math.floor(Date.now() / 60_000) - 1) * 60_000
).toISOString();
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

/** The stand-in account's own number, as its backend names it in accounts::list. */
const ME = "+15550199";
/** How a write names the stand-in account as the one it is sent from: its number, its id beside it. */
const FROM = `${ME} (alpha:acc)`;
/** While `now`, the stand-in backends' accounts lists fail, as a backend that cannot say. */
const accountsDown = { now: false };
const contactId = "cccccccc-1111-4000-8000-333333333333";
const unnamedPhone = "+15550123";
const byPhone = { id: "phone-contact", name: contactId, phone: unnamedPhone };
const byName = { id: "named-contact", name: "A Contact" };

const directory = (query: string) => {
  if (query === unnamedPhone) {
    return [byPhone];
  }
  if (query === byName.name) {
    return [byName];
  }
  return query === "@unlisted"
    ? [{ id: contactId, name: contactId }]
    : [{ id: "ada", name: "Ada" }];
};

const me = { id: "me", is_self: true, name: "Me" };
const signalId = "aaaaaaaa-0000-4000-8000-111111111111";
const signalUser = `@signal_${signalId}:example.org`;
const otherSignalUser =
  "@signal_bbbbbbbb-0000-4000-8000-222222222222:example.org";
const longName = "🦊".repeat(110);
const firstLabel = "Signal user #69b26a8a71ab on example.org";
const secondLabel = "Signal user #f8a61aad9b0f on example.org";
/**
 * What the stand-in backends say a chat is. Ids that say self are the person's own; the
 * lookalikes look like it too, each the way a backend can mislead: a group whose new member
 * the backend has not seen, a bridge that marks another identity as the account itself, a
 * channel that counts only its owner.
 */
const chatAt = (id: string): Chat => {
  // A chat whose id says acc2 is held by a second account of the same network.
  const base = {
    ...chat(id, "2026-12-01"),
    account: id.includes("acc2") ? "acc2" : "acc",
  };
  if (id.startsWith("signal-long")) {
    const group = id === "signal-long-group";
    const ids = group
      ? [signalUser, otherSignalUser]
      : [id === "signal-long" ? signalUser : otherSignalUser];
    return {
      ...base,
      kind: group ? "group" : "direct",
      network: "Signal",
      participant_count: group ? 4 : 2,
      participants: [me, ...ids.map((user) => ({ id: user, name: longName }))],
      title: group ? "Family" : longName,
    };
  }
  if (id === "signal") {
    return {
      ...base,
      network: "Signal",
      participants: [me, { id: signalUser, name: signalId }],
      title: signalId,
    };
  }
  if (id === "large-group") {
    const others = Array.from({ length: 9 }, (_, index) => ({
      id: `member-${index}`,
      name: `Example member with full name ${index}`,
    }));
    return {
      ...base,
      kind: "group",
      participant_count: others.length + 1,
      participants: [me, ...others],
    };
  }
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
    participants: [me, { id: "ada", name: "Ada", phone: "+15550100" }],
    title: "Ada",
  };
};

const done = () => ({ done: true as const });

/**
 * Chats that gained a member since anyone looked, by the backend's id: the backend now reports
 * the account and Ada in each.
 */
const grown = new Set<string>();

/** What a backend that always says there is more gives to read on with. */
type Stalled = "the same cursor" | "a new cursor";

const backend = (
  name: string,
  failing = false,
  contacts?: readonly Person[],
  stalled?: Stalled
) => {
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
      failing || accountsDown.now
        ? Effect.die("down")
        : Effect.succeed({
            accounts: [
              {
                backend: name,
                id: "acc",
                network: "WhatsApp",
                self: { id: "me", is_self: true, name: "Me", phone: ME },
                status: "connected" as const,
              },
            ],
          })
    ),
    implement(
      b.chats,
      seen(b.chats.id, (input: { cursor?: string; kind?: string }) => {
        if (input.kind === "direct" && stalled === "a new cursor") {
          return {
            chats: [chatAt("self")],
            has_more: true,
            older: `${input.cursor ?? "alpha"}+`,
          };
        }
        if (input.kind === "direct" && input.cursor === "alpha-page-2") {
          return {
            chats: [chatAt("self")],
            has_more: stalled === "the same cursor",
            older: "alpha-page-2",
          };
        }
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
        : Effect.succeed({
            chat: chatAt(grown.has(input.chat) ? "self-grown" : input.chat),
          });
    }),
    implement(
      b.people,
      seen(b.people.id, (input: { query: string }) => ({
        people: contacts ?? directory(input.query),
      }))
    ),
    implement(
      b.block,
      seen(b.block.id, () => ({ done: true as const }))
    ),
    implement(
      b.get,
      seen(b.get.id, (input: { message: string }) => ({
        message: {
          ...message(input.message, MINE_AT),
          // The person's own, so that they can edit and delete it.
          from_me: true,
        },
      }))
    ),
    implement(
      b.list,
      seen(b.list.id, () => ({
        has_more: false,
        messages: [message("m1", "2026-12-01T10:00:00Z")],
      }))
    ),
    implement(b.send, (input: { chat: string; text?: string }) => {
      asked.push({ id: b.send.id, input });
      return failing || input.text?.startsWith("… this part is lost") === true
        ? Effect.die("down")
        : Effect.succeed({ chat: input.chat, message: "pending-1" });
    }),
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
    implement(b.arrange, seen(b.arrange.id, done)),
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

/** An object in the storage stand-in. */
interface StoredObject {
  readonly body: string;
  readonly content_type: string;
  readonly etag: string;
  readonly last_modified: string;
  /** What a read finds instead: another object put under the key after its metadata was read. */
  readonly swapped?: { readonly body: string; readonly etag: string };
}

/** The etag storage gives a body, as S3 does for a single part: its MD5, quoted. */
const etagOf = (body: string) =>
  `"${createHash("md5").update(Buffer.from(body, "base64")).digest("hex")}"`;

/** iii's storage worker, standing in: objects by bucket and key, base64. */
const stored = new Map<string, StoredObject>();
const storedAt = (
  body: string,
  content_type: string,
  last_modified = new Date().toISOString()
): StoredObject => ({ body, content_type, etag: etagOf(body), last_modified });
// A missing object crashes the stand-in, as the engine reports any failure of the callee.
const objectAt = (bucket: string, key: string) =>
  Effect.fromNullishOr(stored.get(`${bucket}/${key}`)).pipe(Effect.orDie);
const storage = [
  implement(headObject, ({ bucket, key }) =>
    objectAt(bucket, key).pipe(
      Effect.map((found) => ({
        content_type: found.content_type,
        etag: found.etag,
        last_modified: found.last_modified,
        size: Buffer.byteLength(found.body, "base64"),
      }))
    )
  ),
  implement(getObject, ({ bucket, key }) =>
    objectAt(bucket, key).pipe(
      Effect.map((found) => {
        const now = found.swapped ?? found;
        const size = Buffer.byteLength(now.body, "base64");
        return {
          body_base64: now.body,
          content_type: found.content_type,
          etag: now.etag,
          length: size,
          offset: 0,
          size,
        };
      })
    )
  ),
  implement(putObject, ({ body_base64, bucket, content_type, key }) => {
    const object = storedAt(body_base64, content_type);
    stored.set(`${bucket}/${key}`, object);
    return Effect.succeed({
      etag: object.etag,
      size: Buffer.byteLength(body_base64, "base64"),
    });
  }),
  implement(listObjects, ({ bucket, cursor, limit, prefix }) => {
    const keys = [...stored.keys()]
      .filter((each) => each.startsWith(`${bucket}/${prefix}`))
      .toSorted();
    // The cursor is the last key given, as S3's continuation is: deleting listed keys moves
    // nothing that comes after.
    const after = keys.filter(
      (each) => (cursor ?? null) === null || each > `${bucket}/${cursor}`
    );
    const objects = after.slice(0, limit).map((each) => ({
      key: each.slice(bucket.length + 1),
      last_modified: stored.get(each)?.last_modified ?? "",
      size: Buffer.byteLength(stored.get(each)?.body ?? "", "base64"),
    }));
    return Effect.succeed({
      next_cursor: after.length > limit ? (objects.at(-1)?.key ?? null) : null,
      objects,
    });
  }),
  implement(deleteObject, ({ bucket, key }) =>
    Effect.succeed({ deleted: stored.delete(`${bucket}/${key}`) })
  ),
] as const;
stored.set("messages/photos/a.png", storedAt("AQID", "image/png"));
stored.set("private/secret.png", storedAt("AQID", "image/png"));
stored.set("messages/photos/swapped.png", {
  ...storedAt("AQID", "image/png"),
  swapped: { body: "BAUG", etag: etagOf("BAUG") },
});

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
    /** What the engine says of that caller's connection; that it is that worker unless given. */
    readonly recognised?: Recognition;
    readonly contacts?: readonly Person[];
    readonly guarded?: boolean;
    /** What the engine answers instead of running a function, by its id. */
    readonly engineFails?: Readonly<Record<string, string>>;
    /** The function a failure of `engineFails` came from, when the one asked only passed it on. */
    readonly failsFrom?: string;
    readonly rules?: Rules;
    /** The buckets the hub's environment names; the attachments bucket and sending from it unless given. */
    readonly buckets?: FileBuckets;
    /** The chats the hub's environment names as the person's own; four of the stand-in's unless given. */
    readonly ownChats?: readonly string[];
    /** Agents may read every network, so the hub looks none up; the shipped defaults otherwise. */
    readonly everyNetwork?: boolean;
    readonly stalled?: Stalled;
    /** The hub as it ships, which refuses the writes no backend carries yet; as built otherwise. */
    readonly shipped?: boolean;
    /** Counts the pace in iii's state, as the hub does, rather than in memory. */
    readonly paceInState?: boolean;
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
              origin: options.failsFrom,
            })
          );
    },
    name: manifest.name,
    onEvent: (event: WideEvent) => {
      events.push(event);
    },
  };
  const served = serve(
    ...(options.shipped === true ? functions : asBuiltFunctions),
    ...backend("alpha", false, options.contacts, options.stalled),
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
  // The message history on a fresh database of the stand-in, migrated.
  const database = postgresInMemory();
  onTestFinished(database.close);
  const history = historyLayer("messages", Effect.void).pipe(
    Layer.provideMerge(sqlClient({ dialect: "postgres" })),
    Layer.provideMerge(database.layer)
  );
  const worker = Layer.mergeAll(
    options.guarded === true ? served.pipe(Layer.provide(guard())) : served,
    sweep.layer
  ).pipe(
    Layer.provideMerge(history),
    Layer.provide(knownLayer),
    // The chats named as the person's own, as the hub's environment would give them.
    Layer.provide(
      Layer.succeed(
        OwnChats,
        options.ownChats ?? [
          "alpha:self",
          "beta:!self:example.org",
          "alpha:self-grown",
          "alpha:self-gone",
        ]
      )
    ),
    Layer.provide(
      Layer.succeed(
        Buckets,
        options.buckets ?? {
          attachments: Option.some("messages"),
          sendFrom: ["messages"],
        }
      )
    ),
    Layer.provide(
      RateLimiter.layer.pipe(
        Layer.provide(
          options.paceInState === true
            ? RateLimiterStore.layer({ scope: "messages.pace" })
            : RateLimiter.layerStoreMemory
        )
      )
    ),
    Layer.provide(
      settings.of({
        agentsMayRead: {
          otherNetworks: options.everyNetwork === true,
          signal: true,
          telegram: options.everyNetwork === true,
          whatsapp: true,
          x: true,
        },
        attachmentHours: 24,
        backendSeconds: 5,
        backfillDays: 90,
        backfillPages: 10,
        historyGapDeletions: 100,
        historyGaps: 1000,
        historyPage: 50,
        historyRetryMostSeconds: 300,
        historyRetrySeconds: 5,
        mostFileMegabytes: 10,
        sendsPerHour: 60,
        sendsPerMinute: 2,
      })
    ),
    Layer.provideMerge(
      testLayer(
        options.caller === undefined
          ? engine
          : {
              ...engine,
              caller: {
                recognised: options.recognised ?? "recognised",
                worker: options.caller,
              },
            }
      )
    )
  );
  const result = await Effect.runPromise(
    Effect.andThen(historyReady, Effect.result(effect)).pipe(
      Effect.provide(worker)
    )
  );
  return { events, result };
};

/** What a write in the stand-in's chat with Ada shows, as messages::chats::get gives it. */
const ada = {
  chat: "alpha:room",
  from: FROM,
  network: "WhatsApp",
  recipients: "Ada (+15550100)",
  to: "Ada",
};
const ALONE = "nobody but the account";

test("lists every backend's accounts with the backend on each id, and says which could not answer", async () => {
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

test("merges chats newest first, and a joined cursor asks only the backend with more, with its own cursor", async () => {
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

test("own candidates include later pages even when the first has no match", async () => {
  const { result } = await run(call(contracts.chatsOwnCandidates, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.chats.map((each) => each.chat),
    ["alpha:self"]
  );
  assert.deepEqual(
    result.success.unanswered.map((each) => each.backend),
    ["gamma"]
  );
  assert.equal(result.success.has_more, false);
  assert.deepEqual(
    asked.filter(({ id }) => id === "messages-alpha::chats::list"),
    [
      {
        id: "messages-alpha::chats::list",
        input: { kind: "direct", limit: 100 },
      },
      {
        id: "messages-alpha::chats::list",
        input: { cursor: "alpha-page-2", kind: "direct", limit: 100 },
      },
    ]
  );
});

test("a repeated cursor leaves the candidates found so far and says there may be more", async () => {
  const { result } = await run(call(contracts.chatsOwnCandidates, {}), {
    stalled: "the same cursor",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.chats.map((each) => each.chat),
    ["alpha:self"]
  );
  assert.equal(result.success.has_more, true);
});

test("a backend that never stops saying there is more is read five pages far", async () => {
  const { result } = await run(call(contracts.chatsOwnCandidates, {}), {
    stalled: "a new cursor",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.has_more, true);
  assert.equal(
    asked.filter(({ id }) => id === "messages-alpha::chats::list").length,
    5
  );
});

test("the one account a listing names fails it when its backend does not answer: an empty page would read as no chats", async () => {
  const { result } = await run(call(chatsList, { account: "gamma:acc" }), {
    everyNetwork: true,
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof CallFailed,
    JSON.stringify(result)
  );
  assert.equal(result.failure.functionId, "messages-gamma::chats::list");
});

test("sends through the chat's backend with the network's id, and keeps the text off the wide event", async () => {
  gate.clear();
  const input = {
    chat: "beta:!self:example.org",
    from: `${ME} (beta:acc)`,
    network: "whatsapp",
    recipients: ALONE,
    text: "a private message",
    to: "notes",
  };
  gate.allow(send, input, "s_1");
  const { events, result } = await run(
    call(send, input, { metadata: { __harness_session: "s_1" } }),
    { caller: "harness" }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    chat: "beta:!self:example.org",
    message: "pending-1",
  });
  // The chat is looked up first to check what the call shows; what was only shown is not sent.
  assert.deepEqual(asked, [
    { id: "messages-beta::chats::get", input: { chat: "!self:example.org" } },
    {
      id: "messages-beta::send",
      input: {
        account: "acc",
        chat: "!self:example.org",
        text: "a private message",
      },
    },
  ]);
  assert.ok(!JSON.stringify(events).includes("a private message"));
});

test("puts the backend on a message's chat, account and attachments", async () => {
  const { result } = await run(call(list, { chat: "alpha:room" }));
  assert.ok(result._tag === "Success");
  const [first] = result.success.messages;
  assert.equal(first?.chat, "alpha:room");
  assert.equal(first?.account, "alpha:acc");
  assert.equal(first?.attachments[0]?.id, "alpha:mxc://file");
});

test("a backend's NotSupported reaches the caller typed", async () => {
  const { result } = await run(call(markUnread, ada));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotSupported
  );
  assert.equal(result.failure.route, "not_possible");
});

test("an id without its backend is BadId; a backend that is not running is NoSuchBackend naming those that are", async () => {
  const bad = await run(call(list, { chat: "!room:example.org" }));
  assert.ok(
    bad.result._tag === "Failure" && bad.result.failure instanceof BadId
  );
  const missing = await run(call(list, { chat: "delta:room" }));
  assert.ok(
    missing.result._tag === "Failure" &&
      missing.result.failure instanceof NoSuchBackend
  );
  assert.deepEqual(missing.result.failure.running, ["alpha", "beta", "gamma"]);
});

test("a chat and an account of different backends is BadId, before any backend is asked", async () => {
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

test("a backend's event is raised as messages::on-message, the backend taken from the engine's name for the caller", async () => {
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

test("a backend cannot hand over an event as another: the engine's name for the caller decides", async () => {
  const { result } = await run(call(deliver, { event: handed }), {
    caller: "messages-beta",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.event_id, "beta:new/room/m9");
});

/** A delivery from `options`' caller that must be refused with nothing raised. */
const refusedFrom = async (options: {
  readonly caller?: string;
  readonly recognised?: Recognition;
}) => {
  const { events, result } = await run(
    call(deliver, { event: handed }),
    options
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Refused);
  assert.deepEqual(raisedEvents(events), []);
};

test("an event from a caller the engine does not name, or that is no backend, is refused and nothing is raised", async () => {
  await refusedFrom({});
  await refusedFrom({ caller: "some-worker" });
  await refusedFrom({ caller: "messages" });
  await refusedFrom({ caller: "messages-alpha", recognised: "elsewhere" });
});

test("while the engine does not say who called, an event is not raised, and its backend knows it", async () => {
  const { events, result } = await run(call(deliver, { event: handed }), {
    caller: "messages-alpha",
    recognised: "unanswered",
  });
  assert.ok(result._tag === "Failure");
  assert.ok(neverLanded(result.failure, deliver));
  assert.deepEqual(raisedEvents(events), []);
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

test("an event the engine does not take fails the delivery, saying whether it may have landed", async () => {
  await notTaken("function_not_found", "no");
  await notTaken("FORBIDDEN", "no");
  await notTaken("TIMEOUT", "unknown");
});

test("a cursor given out for another call is BadId, never passed to a backend as its own", async () => {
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

for (const [what, cursors] of Object.entries({
  "a name that is none": { "Not a backend": "p2" },
  "a name that is none beside a backend's": {
    "Not a backend": "x",
    alpha: "p2",
  },
  "no name": {},
})) {
  test(`a joined cursor with ${what} is BadId, and no backend is asked`, async () => {
    const cursor = Buffer.from(JSON.stringify(cursors)).toString("base64url");
    const { result } = await run(call(chatsList, { cursor }));
    assert.ok(result._tag === "Failure" && result.failure instanceof BadId);
    assert.deepEqual(asked, []);
  });
}

test("a write that shows another recipient or network than the chat's is refused, and nothing is sent", async () => {
  gate.clear();
  const toGrace = { ...ada, text: "x", to: "Grace" };
  const onSignal = { ...ada, network: "Signal", text: "x" };
  gate.allow(send, toGrace, "s_1");
  gate.allow(send, onSignal, "s_1");
  const wrongPerson = await run(
    call(send, toGrace, { metadata: { __harness_session: "s_1" } }),
    { caller: "harness" }
  );
  assert.ok(
    wrongPerson.result._tag === "Failure" &&
      wrongPerson.result.failure instanceof NotWhatWasShown
  );
  assert.equal(wrongPerson.result.failure.field, "to");
  const wrongNetwork = await run(
    call(send, onSignal, { metadata: { __harness_session: "s_1" } }),
    { caller: "harness" }
  );
  assert.ok(
    wrongNetwork.result._tag === "Failure" &&
      wrongNetwork.result.failure instanceof NotWhatWasShown
  );
  assert.ok(!asked.some((each) => each.id.endsWith("::send")));
});

test("recipients that only look like the chat's, by space or capitals, are refused, and nothing is sent", async () => {
  for (const recipients of [
    `${" ".repeat(110)}${ada.recipients}`,
    ada.recipients.toUpperCase(),
  ]) {
    gate.clear();
    const input = { ...toAda, recipients };
    gate.allow(send, input, "s_1");
    // oxlint-disable-next-line no-await-in-loop -- they share one gate.
    const { result } = await run(call(send, input, fromSession), asHarness);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasShown,
      JSON.stringify(result)
    );
    assert.equal(result.failure.field, "recipients");
    assert.ok(wroteNothing());
  }
});

test("writes to people keep a person's pace, whoever calls: the third in a minute is TooFast", async () => {
  gate.clear();
  // Three sends the person allowed, each once: the pace holds even what was approved.
  const approvedSend = (text: string) => {
    const input = {
      chat: "alpha:self",
      from: FROM,
      network: "WhatsApp",
      recipients: ALONE,
      text,
      to: "Notes",
    };
    gate.allow(send, input, "s_1");
    return call(send, input, { metadata: { __harness_session: "s_1" } });
  };
  const first = approvedSend("x");
  const second = approvedSend("y");
  const third = approvedSend("z");
  const { result } = await run(
    Effect.gen(function* three() {
      yield* first;
      yield* second;
      return yield* third;
    }),
    { caller: "harness" }
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof TooFast);
  assert.equal(result.failure.network, "WhatsApp");
  // It names the account whose pace it is: each of a network's accounts keeps its own.
  assert.equal(result.failure.account, "alpha:acc");
  assert.equal(asked.filter((each) => each.id.endsWith("::send")).length, 2);
});

test("each account of a network keeps its own pace: two numbers' writes do not share a budget", async () => {
  gate.clear();
  // Two of the person's own WhatsApp chats, one per account, sendsPerMinute (2) to each.
  const approvedSend = (own: string, text: string) => {
    const input = {
      chat: own,
      // The second account is in no accounts list of the stand-in: it is named by its id.
      from: own.includes("acc2") ? "alpha:acc2" : FROM,
      network: "WhatsApp",
      recipients: ALONE,
      text,
      to: "Notes",
    };
    gate.allow(send, input, "s_1");
    return call(send, input, { metadata: { __harness_session: "s_1" } });
  };
  const sends = [
    approvedSend("alpha:self", "a"),
    approvedSend("alpha:self-acc2", "b"),
    approvedSend("alpha:self", "c"),
    approvedSend("alpha:self-acc2", "d"),
  ];
  const third = approvedSend("alpha:self", "e");
  const { result } = await run(
    Effect.gen(function* four() {
      for (const each of sends) {
        yield* each;
      }
      return yield* third;
    }),
    { caller: "harness" }
  );
  // Four went, two per account; the first account's third in the minute is TooFast.
  assert.ok(result._tag === "Failure" && result.failure instanceof TooFast);
  assert.equal(result.failure.account, "alpha:acc");
  assert.equal(asked.filter((each) => each.id.endsWith("::send")).length, 4);
});

const toAda = { ...ada, text: "hello" };

/** A file in the storage stand-in, as a write names it. */
const photo = {
  file: { bucket: "messages", etag: etagOf("AQID"), key: "photos/a.png" },
  file_name: "a.png",
  mime_type: "image/png",
  size_bytes: 3,
};

/** A chat named as the person's own, as a write shows it. */
const named = (id: string, recipients = ALONE) => ({
  chat: id,
  from: FROM,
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

test("a pace's counters name no account: they are keyed on a digest of its id, which holds a bridged account's number", async () => {
  gate.clear();
  const input = { ...named("alpha:self"), text: "a" };
  gate.allow(send, input, "s_1");
  const { result } = await run(
    Effect.gen(function* sendingThenListing() {
      yield* call(send, input, fromSession);
      return yield* call(stateKeys, { scope: "messages.pace" });
    }),
    { ...asHarness, paceInState: true }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { keys } = result.success;
  assert.equal(keys.length, 2, JSON.stringify(keys));
  for (const key of keys) {
    assert.ok(!key.includes("acc"), `${key} names the account`);
  }
});

test("a send's approval line names which of the person's accounts sends it, for one account and for two of one network", async () => {
  // A second WhatsApp number of the person's, with its own chat with Ada.
  const fromSecond = {
    ...toAda,
    chat: "alpha:room-acc2",
    from: "+15550177 (alpha:acc2)",
  };
  const { result } = await run(
    Effect.all([
      call(describeSend, { arguments: toAda }),
      call(describeSend, { arguments: fromSecond }),
    ])
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, [
    {
      summary:
        'Send "hello" in "Ada" on WhatsApp, seen by "Ada (+15550100)", chat alpha:room. As "+15550199 (alpha:acc)"',
    },
    {
      summary:
        'Send "hello" in "Ada" on WhatsApp, seen by "Ada (+15550100)", chat alpha:room-acc2. As "+15550177 (alpha:acc2)"',
    },
  ]);
});

test("messages::chats::get names the sending account by its own number with its id beside it, else by its id", async () => {
  const first = await run(call(chatsGet, { chat: "alpha:room" }));
  assert.ok(first.result._tag === "Success");
  assert.equal(first.result.success.shown.from, FROM);
  // The stand-in's accounts list does not know the second account: it is named by its id.
  const second = await run(call(chatsGet, { chat: "alpha:room-acc2" }));
  assert.ok(second.result._tag === "Success");
  assert.equal(second.result.success.shown.from, "alpha:acc2");
  // An accounts list that fails costs only the name: the chat is read, named by its id alone.
  accountsDown.now = true;
  onTestFinished(() => {
    accountsDown.now = false;
  });
  const without = await run(call(chatsGet, { chat: "alpha:room" }));
  assert.ok(without.result._tag === "Success", JSON.stringify(without.result));
  assert.equal(without.result.success.shown.from, "alpha:acc");
});

// The same number shown beside another account's id (two accounts that both read +15550199),
// another number beside this account's id, and the number alone.
for (const from of [`${ME} (alpha:acc2)`, "+15550177 (alpha:acc)", ME]) {
  test(`a write in a chat naming ${JSON.stringify(from)} as its sender is refused on the account's id or name, and nothing is sent`, async () => {
    gate.clear();
    const wrong = { ...toAda, from };
    gate.allow(send, wrong, "s_1");
    const refused = await run(call(send, wrong, fromSession), asHarness);
    assert.ok(
      refused.result._tag === "Failure" &&
        refused.result.failure instanceof NotWhatWasShown &&
        refused.result.failure.field === "from",
      JSON.stringify(refused.result)
    );
    assert.equal(reached("::send"), 0);
  });
}

test("a write in a chat naming its account by the id alone goes while the accounts list cannot answer", async () => {
  accountsDown.now = true;
  onTestFinished(() => {
    accountsDown.now = false;
  });
  gate.clear();
  const byId = { ...toAda, from: "alpha:acc" };
  gate.allow(send, byId, "s_1");
  const sent = await run(call(send, byId, fromSession), asHarness);
  assert.equal(sent.result._tag, "Success", JSON.stringify(sent.result));
  assert.equal(reached("::send"), 1);
});

test("a write that names another of the person's accounts than the chat's is refused, nothing is sent, and the number stays off the wide events", async () => {
  gate.clear();
  const wrong = { ...toAda, from: "+15550177 (alpha:acc2)" };
  gate.allow(send, wrong, "s_1");
  const refused = await run(call(send, wrong, fromSession), asHarness);
  assert.ok(
    refused.result._tag === "Failure" &&
      refused.result.failure instanceof NotWhatWasShown &&
      refused.result.failure.field === "from",
    JSON.stringify(refused.result)
  );
  assert.equal(reached("::send"), 0);

  gate.clear();
  gate.allow(send, toAda, "s_1");
  const sent = await run(call(send, toAda, fromSession), asHarness);
  assert.equal(sent.result._tag, "Success", JSON.stringify(sent.result));
  for (const events of [refused.events, sent.events]) {
    assert.ok(!eventText(events).includes(ME));
  }
});

test("a text longer than approval-gate's card shows is refused before the approval is spent, and nothing is sent", async () => {
  gate.clear();
  const long = { ...toAda, text: "a".repeat(257) };
  gate.allow(send, long, "s_1");
  const { result } = await run(call(send, long, fromSession), asHarness);
  assert.equal(reasonOf(result), "not_shown_in_full");
  assert.equal(gate.size, 1);
  assert.ok(wroteNothing());
});

test("a send to the person's own chat still needs the approval of exactly that call, from a worker or the harness", async () => {
  gate.clear();
  const note = { ...named("alpha:self"), text: "a note" };
  const fromWorker = await run(call(send, note, fromSession), {
    caller: "notify",
  });
  assert.equal(reasonOf(fromWorker.result), "not_through_harness");
  assert.ok(wroteNothing());
  const unapproved = await run(call(send, note, fromSession), asHarness);
  assert.equal(reasonOf(unapproved.result), "not_allowed");
  // Asked before the chat is even looked up: no backend is reached.
  assert.deepEqual(asked, []);
  gate.allow(send, note, "s_1");
  const approved = await run(call(send, note, fromSession), asHarness);
  assert.ok(approved.result._tag === "Success", JSON.stringify(approved));
  assert.equal(reached("::send"), 1);
});

const noteToSelf = {
  chat: "alpha:self",
  from: `${ME} (alpha:acc)`,
  network: "whatsapp",
  recipients: ALONE,
  text: "a private message",
  to: "notes",
};

for (const code of [
  "TIMEOUT",
  "invocation_failed",
  "invocation_stopped",
  "undecodable_failure",
]) {
  test(`a send whose answer is lost (${code}) may have gone out: it is never said to have failed`, async () => {
    gate.clear();
    gate.allow(send, noteToSelf, "s_1");
    const { events, result } = await run(
      call(send, noteToSelf, { metadata: { __harness_session: "s_1" } }),
      { caller: "harness", engineFails: { "messages-alpha::send": code } }
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof OutcomeUnknown,
      JSON.stringify(result)
    );
    assert.equal(result.failure.backend, "alpha");
    assert.match(
      result.failure.reason,
      code === "TIMEOUT" ? /^no answer in 5 seconds$/u : new RegExp(code, "u")
    );
    assert.ok(!JSON.stringify(events).includes("a private message"));
    // The approval was for one try: the same call again is not the person's allow.
    const again = await run(
      call(send, noteToSelf, { metadata: { __harness_session: "s_1" } }),
      { caller: "harness" }
    );
    assert.ok(
      again.result._tag === "Failure" &&
        again.result.failure instanceof NeedsPersonApproval
    );
  });
}

for (const code of [
  "caller_unanswered",
  "denied",
  "FORBIDDEN",
  "held",
  "invalid_input",
  "rules_unavailable",
]) {
  test(`a send the engine stopped before the backend ran (${code}) keeps its code`, async () => {
    gate.clear();
    gate.allow(send, noteToSelf, "s_1");
    const { result } = await run(
      call(send, noteToSelf, { metadata: { __harness_session: "s_1" } }),
      { caller: "harness", engineFails: { "messages-alpha::send": code } }
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof CallFailed,
      JSON.stringify(result)
    );
    assert.equal(result.failure.code, code);
  });
}

test("a send whose backend passed on that somebody else did not say who called may have gone out", async () => {
  const { result } = await run(tellThePerson({ text: "the parcel came" }), {
    ...fromNotify,
    engineFails: { "messages-alpha::send": "caller_unanswered" },
    failsFrom: "storage::getObject",
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof OutcomeUnknown,
    JSON.stringify(result)
  );
});

test("a note to the person whose answer is lost may have gone out; a read whose answer is late is unavailable", async () => {
  gate.clear();
  const told = await run(tellThePerson({ text: "the parcel came" }), {
    ...fromNotify,
    engineFails: { "messages-alpha::send": "TIMEOUT" },
  });
  assert.ok(
    told.result._tag === "Failure" &&
      told.result.failure instanceof OutcomeUnknown,
    JSON.stringify(told.result)
  );
  const read = await run(call(chatsGet, { chat: "alpha:self" }), {
    engineFails: { "messages-alpha::chats::get": "TIMEOUT" },
    everyNetwork: true,
  });
  assert.ok(
    read.result._tag === "Failure" &&
      read.result.failure instanceof BackendUnavailable,
    JSON.stringify(read.result)
  );
});

test("a call the rules hold for a person is refused, and nothing is sent", async () => {
  const { result } = await run(call(send, toAda), {
    guarded: true,
    rules: { decision: "hold", reason: "a person has to decide" },
  });
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "held");
  assert.ok(!asked.some((each) => each.id.endsWith("::send")));
});

test("a person a write names must still be found under that id with that name", async () => {
  gate.clear();
  const blocking = {
    account: "alpha:acc",
    blocked: true,
    from: FROM,
    network: "WhatsApp",
    person: { id: "ada", name: "Ada" },
  };
  // Unapproved, it is refused before anyone is looked up.
  const blocked = await run(
    call(peopleBlock, blocking, fromSession),
    asHarness
  );
  assert.equal(reasonOf(blocked.result), "not_allowed");
  assert.deepEqual(asked, []);
  // Approved, a name that is not the id's is refused, and that approval is spent.
  const grace = { ...blocking, person: { id: "ada", name: "Grace" } };
  gate.allow(peopleBlock, grace, "s_1");
  const wrong = await run(call(peopleBlock, grace, fromSession), asHarness);
  assert.ok(
    wrong.result._tag === "Failure" &&
      wrong.result.failure instanceof NotWhatWasShown
  );
  assert.equal(wrong.result.failure.field, "person");
  // Names stay out of the message, which reaches wide events.
  assert.ok(!wrong.result.failure.message.includes("Grace"));
  assert.ok(wroteNothing());
  assert.equal(gate.size, 0);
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
const lookalike = (
  chatId: string,
  to: string,
  recipients: string,
  how: string
) => {
  test(`a chat that only looks like the person's own needs the approval: ${how}`, async () => {
    gate.clear();
    const { result } = await run(
      call(
        send,
        {
          chat: chatId,
          from: FROM,
          network: "WhatsApp",
          recipients,
          text: "x",
          to,
        },
        fromSession
      ),
      asHarness
    );
    assert.equal(reasonOf(result), "not_allowed");
    assert.ok(wroteNothing());
  });
};

lookalike(
  "alpha:unsynced-group",
  "Family",
  "others who are not known",
  "a group whose new member the backend has not seen yet"
);
lookalike(
  "alpha:puppets",
  "Notes",
  ALONE,
  "a chat whose bridge marks another identity as the account itself"
);
lookalike(
  "alpha:channel",
  "Announcements",
  "others who are not known",
  "a channel that counts only its owner"
);

test("the chats the person named are what messages::chats::own lists", async () => {
  const { result: own } = await run(call(chatsOwn, {}));
  assert.ok(own._tag === "Success");
  assert.deepEqual(
    own.success.chats
      .filter((each) => !each.chat.includes("-"))
      .map((each) => [each.chat, each.alone]),
    [
      ["alpha:self", true],
      ["beta:!self:example.org", true],
    ]
  );
});

test("a named chat that gained a member needs the approval like any other", async () => {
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

test("a named chat the backend cannot read is refused, and nothing is sent", async () => {
  gate.clear();
  const input = { ...named("alpha:self-gone"), text: "x" };
  gate.allow(send, input, "s_1");
  const { result } = await run(call(send, input, fromSession), asHarness);
  assert.ok(result._tag === "Failure" && result.failure instanceof Refused);
  assert.ok(!asked.some((each) => each.id.endsWith("::send")));
});

test("nothing reaches a named chat unapproved: a text, a file, members, a poll or a call", async () => {
  gate.clear();
  const writes: Effect.Effect<unknown, unknown, IIIWorker>[] = [
    call(send, { ...named("alpha:self"), text: "a note" }, fromSession),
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

test("arranging or marking a chat unread changes only what the owner sees: no approval", async () => {
  gate.clear();
  const archived = await run(call(chatsArrange, { ...ada, archived: true }));
  assert.ok(archived.result._tag === "Success");
  // Arranging reaches the backend's arrange alone, never its update.
  assert.deepEqual(
    asked.filter((each) => !each.id.endsWith("::chats::get")),
    [
      {
        id: "messages-alpha::chats::arrange",
        input: { account: "acc", archived: true, chat: "room" },
      },
    ]
  );
  // The stand-in backend cannot mark unread: reaching it is what shows nothing asked first.
  const unread = await run(call(markUnread, ada));
  assert.ok(
    unread.result._tag === "Failure" &&
      unread.result.failure instanceof NotSupported
  );
  assert.deepEqual(gate.asked, []);
});

test("a group's new name reaches the backend's update alone, never its arrange, on the person's approval", async () => {
  gate.clear();
  const renaming = { ...ada, title: "Dinner" };
  gate.allow(chatsUpdate, renaming, "s_1");
  const { result } = await run(
    call(chatsUpdate, renaming, fromSession),
    asHarness
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    asked.filter((each) => !each.id.endsWith("::chats::get")),
    [
      {
        id: "messages-alpha::chats::update",
        input: { account: "acc", chat: "room", title: "Dinner" },
      },
    ]
  );
});

/** Every send that went to a backend: which one, and what it was given. */
const sends = () => asked.filter((each) => each.id.endsWith("::send"));

/** A messages::notes::send as another worker makes it, unattended: `notify`, no session, no allow. */
const fromNotify = { caller: "notify" } as const;
const tellThePerson = (input: { readonly text: string }) =>
  call(notesSend, input);

test("messages::notes::send from another worker tells the person without asking: the gate is never asked", async () => {
  gate.clear();
  const { result } = await run(
    tellThePerson({ text: "the parcel came" }),
    fromNotify
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.chat, "alpha:self");
  assert.deepEqual(gate.asked, []);
  assert.deepEqual(
    sends().map((each) => each.id),
    ["messages-alpha::send"]
  );
});

test("messages::notes::send tells the person in their own chat, and keeps the words off the wide events", async () => {
  gate.clear();
  const { events, result } = await run(
    tellThePerson({ text: "the parcel came" }),
    fromNotify
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    chat: "alpha:self",
    message: "pending-1",
  });
  assert.deepEqual(sends(), [
    {
      id: "messages-alpha::send",
      input: { account: "acc", chat: "self", text: "the parcel came" },
    },
  ]);
  assert.ok(!JSON.stringify(events).includes("the parcel came"));
});

test("messages::notes::send sends a note too long for one message in parts, and says so when only its beginning arrived", async () => {
  gate.clear();
  const begin = "a".repeat(3500);
  const long = await run(
    tellThePerson({ text: `${begin} ${"b".repeat(3000)}` })
  );
  assert.ok(long.result._tag === "Success", JSON.stringify(long.result));
  assert.deepEqual(
    sends().map(({ input }) => input),
    [begin, `… ${"b".repeat(3000)}`].map((text) => ({
      account: "acc",
      chat: "self",
      text,
    }))
  );
  const { result } = await run(
    tellThePerson({ text: `${begin}\nthis part is lost ${"b".repeat(3000)}` })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof OutcomeUnknown,
    JSON.stringify(result)
  );
  assert.match(result.failure.reason, /only its beginning surely arrived/u);
  // Two may go in a minute here: a note in parts is one of them.
  const both = await run(
    Effect.all([
      tellThePerson({ text: `${begin} ${"b".repeat(3000)}` }),
      tellThePerson({ text: "hi" }),
    ])
  );
  assert.equal(both.result._tag, "Success", JSON.stringify(both.result));
});

test("messages::notes::send refuses when no chat is named as the person's own, and nothing is sent", async () => {
  gate.clear();
  const { result } = await run(tellThePerson({ text: "x" }), {
    ...fromNotify,
    ownChats: [],
  });
  assert.ok(result._tag === "Failure" && result.failure instanceof NoOwnChat);
  assert.match(result.failure.reason, /no chat is named/u);
  assert.deepEqual(asked, []);
});

test("messages::notes::send refuses when the own chat gained a member after the caller looked, and nothing is sent", async () => {
  gate.clear();
  const only = { ...fromNotify, ownChats: ["alpha:self"] };
  const { result: looked } = await run(call(chatsOwn, {}), only);
  assert.ok(looked._tag === "Success");
  assert.deepEqual(
    looked.success.chats.map((each) => each.alone),
    [true]
  );
  grown.add("self");
  try {
    const { result } = await run(tellThePerson({ text: "x" }), only);
    assert.ok(result._tag === "Failure" && result.failure instanceof NoOwnChat);
    assert.deepEqual(sends(), []);
  } finally {
    grown.delete("self");
  }
});

test("messages::notes::send skips a named chat that is not the person's alone, and one it cannot read, for the next that is", async () => {
  gate.clear();
  const { result } = await run(tellThePerson({ text: "x" }), {
    ...fromNotify,
    ownChats: ["alpha:self-grown", "alpha:self-gone", "beta:!self:example.org"],
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.chat, "beta:!self:example.org");
  assert.deepEqual(
    sends().map((each) => each.id),
    ["messages-beta::send"]
  );
});

test("messages::notes::send fails as BadId on a named id that names no backend: a mistake in the hub's environment, not a chat to pass over", async () => {
  gate.clear();
  const { result } = await run(tellThePerson({ text: "x" }), {
    ...fromNotify,
    ownChats: ["no-backend-here", "alpha:self"],
  });
  assert.ok(result._tag === "Failure" && result.failure instanceof BadId);
  assert.deepEqual(asked, []);
});

test("messages::notes::send takes no chat from its call: one given is not where it goes", async () => {
  // Its contract names no chat and no recipient: text is all it takes.
  assert.deepEqual(
    Object.keys(
      Schema.toJsonSchemaDocument(notesSend.input).schema.properties ?? {}
    ),
    ["text"]
  );
  gate.clear();
  const steered = { chat: "alpha:room", text: "x" };
  const { result } = await run(tellThePerson(steered), fromNotify);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.chat, "alpha:self");
  assert.deepEqual(sends(), [
    {
      id: "messages-alpha::send",
      input: { account: "acc", chat: "self", text: "x" },
    },
  ]);
});

test("Signal approval labels a phone-less recipient but checks the original recipient", async () => {
  gate.clear();
  const room = "alpha:signal";
  const read = await run(call(chatsGet, { chat: room }));
  assert.ok(read.result._tag === "Success");
  const { shown } = read.result.success;
  assert.equal(shown.to, "a Signal contact");
  assert.equal(
    shown.recipients,
    "a Signal contact (Signal user #69b26a8a71ab on example.org)"
  );
  const input = { ...shown, chat: room, text: "hello" };
  const line = await run(call(describeSend, { arguments: input }));
  assert.ok(line.result._tag === "Success");
  const { summary } = line.result.success;
  assert.ok(!summary.includes(signalId), summary);
  assert.ok(
    summary.includes(
      'seen by "a Signal contact (Signal user #69b26a8a71ab on example.org)", '
    ),
    summary
  );

  gate.allow(send, input, "s_1");
  const changed = { ...input, recipients: "Signal user #69b26a8a71ab" };
  const denied = await run(call(send, changed, fromSession), asHarness);
  assert.equal(reasonOf(denied.result), "arguments_changed");
  assert.ok(wroteNothing());
  const sent = await run(call(send, input, fromSession), asHarness);
  assert.ok(sent.result._tag === "Success");
  assert.deepEqual(sends(), [
    {
      id: "messages-alpha::send",
      input: { account: "acc", chat: "signal", text: "hello" },
    },
  ]);
  gate.allow(send, changed, "s_1");
  const mismatch = await run(call(send, changed, fromSession), asHarness);
  assert.ok(
    mismatch.result._tag === "Failure" &&
      mismatch.result.failure instanceof NotWhatWasShown
  );
  assert.equal(mismatch.result.failure.field, "recipients");
  assert.ok(wroteNothing());
});

const signalApproval = async (room: string) => {
  const read = await run(call(chatsGet, { chat: room }));
  assert.ok(read.result._tag === "Success");
  const { shown } = read.result.success;
  const { recipients } = shown;
  assert.ok(recipients !== undefined);
  const input = { ...shown, chat: room, recipients, text: "hello" };
  const line = await run(call(describeSend, { arguments: input }));
  assert.ok(line.result._tag === "Success");
  return { input, summary: line.result.success.summary };
};

test("long identical Signal names keep distinct handles through read-back and approval", async () => {
  gate.clear();
  const first = await signalApproval("alpha:signal-long");
  const second = await signalApproval("alpha:signal-long-other");
  assert.ok(
    first.summary.includes(`…" ("${firstLabel}"), chat `),
    first.summary
  );
  assert.ok(
    second.summary.includes(`…" ("${secondLabel}"), chat `),
    second.summary
  );
  assert.equal(
    first.input.recipients,
    `${"🦊".repeat(96 - firstLabel.length)}… (${firstLabel})`
  );
  const swapped = { ...first.input, recipients: second.input.recipients };
  gate.allow(send, swapped, "s_1");
  const mismatch = await run(call(send, swapped, fromSession), asHarness);
  assert.ok(
    mismatch.result._tag === "Failure" &&
      mismatch.result.failure instanceof NotWhatWasShown
  );
  assert.equal(mismatch.result.failure.field, "recipients");
  assert.ok(wroteNothing());
  gate.allow(send, first.input, "s_1");
  const sent = await run(call(send, first.input, fromSession), asHarness);
  assert.ok(sent.result._tag === "Success");
  assert.deepEqual(sends(), [
    {
      id: "messages-alpha::send",
      input: { account: "acc", chat: "signal-long", text: "hello" },
    },
  ]);
});

test("the line of a group with long names says how many it reaches; the call holds both references", async () => {
  const { input, summary } = await signalApproval("alpha:signal-long-group");
  assert.ok(
    summary.includes(`seen by a group of at least 3 others: "🦊`),
    summary
  );
  const { recipients } = input;
  assert.ok(recipients.includes(`… (${firstLabel}), 🦊`), recipients);
  assert.ok(recipients.endsWith(`… (${secondLabel}), and 1 more`), recipients);
  assert.ok((input.recipients.match(/./gsu) ?? []).length <= 256);
});

test("a pending approval with a clipped Signal recipient cannot authorize a fresh read", async () => {
  gate.clear();
  const { input } = await signalApproval("alpha:signal-long");
  const pending = { ...input, recipients: `${"🦊".repeat(60)}…` };
  gate.allow(send, pending, "s_1");
  const changed = await run(call(send, input, fromSession), asHarness);
  assert.equal(reasonOf(changed.result), "arguments_changed");
  assert.ok(wroteNothing());
  const stale = await run(call(send, pending, fromSession), asHarness);
  assert.ok(
    stale.result._tag === "Failure" &&
      stale.result.failure instanceof NotWhatWasShown
  );
  assert.equal(stale.result.failure.field, "recipients");
  assert.ok(wroteNothing());
});

for (const [network, id] of [
  ["WhatsApp", "@whatsapp_12025550123:example.org"],
  ["Telegram", "@telegram_123456789:example.org"],
  ["Telegram", "@telegram_deadbeef:example.org"],
] as const) {
  test(`${network} approval keeps the whole handle ${id} beside a long name`, async () => {
    const name = "B".repeat(83);
    const recipients = recipientsOf({
      ...chatAt("room"),
      network,
      participants: [me, { id, name }],
    });
    assert.ok(recipients.endsWith(`B… (${id})`), recipients);
    assert.equal(recipients.length, 100);
    const line = await run(
      call(describeSend, { arguments: { ...toAda, network, recipients } })
    );
    assert.ok(line.result._tag === "Success");
    assert.ok(
      line.result.success.summary.includes(`(${id})", chat `),
      line.result.success.summary
    );
  });
}

test("a non-Signal approval hides clipped UUIDs after ordinary and underscored bridge prefixes", async () => {
  const recipients =
    "Ada (@whatsapp_abcdef12-…, Bea (@whatsapp_lid_12345678-1234-…, Cal (@my_bridge_aaaabbbb-4…";
  const line = await run(
    call(describeSend, { arguments: { ...toAda, recipients } })
  );
  assert.ok(line.result._tag === "Success");
  assert.ok(
    line.result.success.summary.includes(
      'seen by "Ada (incomplete WhatsApp id), Bea (incomplete WhatsApp id), Cal (incomplete WhatsApp id)", '
    ),
    line.result.success.summary
  );
});

test("a pending Signal summary never prints a clipped UUID or invents its reference", async () => {
  const prefix = "a".repeat(75);
  const partial = `${prefix} (@signal_aaaaaaaa-0000-…`;
  const input = { ...toAda, network: "Signal", recipients: partial };
  const line = await run(call(describeSend, { arguments: input }));
  assert.ok(line.result._tag === "Success");
  assert.ok(
    line.result.success.summary.includes(
      `seen by "${prefix} (incomplete Signal id)", `
    )
  );
});

test("UUID labels distinguish recipients on every network and leave quoted content alone", async () => {
  const other = "bbbbbbbb-0000-4000-8000-222222222222";
  const account = { account: "alpha:acc", from: FROM, network: "Signal" };
  const person = { id: signalUser, name: "Ada" };
  const input = { ...toAda, recipients: signalUser, to: signalUser };
  const lines = await run(
    Effect.all([
      call(contracts.describeStart, {
        arguments: { ...account, person, text: signalId },
      }),
      call(describeCreate, {
        arguments: {
          ...account,
          people: [person, { id: other, name: "Ada" }],
          title: signalId,
        },
      }),
      call(describeSend, { arguments: { ...input, network: " signal " } }),
      call(describeSend, { arguments: input }),
      call(describeSend, { arguments: { ...input, network: "X" } }),
      call(describeMembers, {
        arguments: {
          ...input,
          add: [person],
          network: "Signal",
          recipients: `a group of 2 besides the account: ${signalUser}, Ada (${other.toUpperCase()})`,
          to: "Family",
        },
      }),
    ])
  );
  assert.ok(lines.result._tag === "Success");
  const [start, create, signal, whatsapp, x, group] = lines.result.success;
  assert.ok(start.summary.includes(`sending "${signalId}"`));
  assert.ok(
    start.summary.includes("Ada (Signal user #69b26a8a71ab on example.org)")
  );
  assert.ok(
    create.summary.includes(
      `Create the group "${signalId}" with Ada (Signal user #69b26a8a71ab on example.org), Ada (Signal user #f8a61aad9b0f)`
    )
  );
  assert.ok(!signal.summary.includes(signalId), signal.summary);
  assert.equal(
    whatsapp.summary,
    `Send "hello" in a WhatsApp contact on WhatsApp, seen by "@signal_#69b26a8a71ab:example.org", chat alpha:room. As "${FROM}"`
  );
  assert.equal(x.summary, whatsapp.summary.replaceAll("WhatsApp", "X"));
  assert.ok(
    group.summary.startsWith(
      "Add Ada (Signal user #69b26a8a71ab on example.org)"
    )
  );
  assert.ok(
    group.summary.endsWith(
      "seen by a group of 2 besides the account: Signal user #69b26a8a71ab on example.org, Ada (Signal user #2c639b4065e7))"
    )
  );
});

test("a generated group title fits the approval card and passes the send check", async () => {
  gate.clear();
  const room = "alpha:large-group";
  const { result } = await run(call(chatsGet, { chat: room }));
  assert.ok(result._tag === "Success");
  const { chat: group, shown } = result.success;
  assert.equal(group.title, shown.to);
  const input = { ...shown, chat: room, text: "hello" };
  gate.allow(send, input, "s_1");
  const sent = await run(call(send, input, fromSession), asHarness);
  assert.equal(sent.result._tag, "Success", JSON.stringify(sent.result));
  assert.match(group.title, /^Example member.*…$/u);
  assert.ok(group.title.length <= 256);
  assert.equal(reached("::send"), 1);
});

/** A message of the person's own in the chat with Ada, as an edit or a deletion shows it. */
const mine = {
  ...ada,
  message: "m1",
  message_text: "a private message",
  sent_at: MINE_AT,
};
/** The same for a deletion, which takes its picture too. */
const mineWhole = { ...mine, message_kind: "image" as const };

test("approvals use the same short reference for every mention of a message id", async () => {
  const target = { ...ada, message: contactId };
  const { result } = await run(
    Effect.all([
      call(describeSend, { arguments: { ...toAda, reply_to: contactId } }),
      call(contracts.describeReact, {
        arguments: { ...target, reaction: "👍" },
      }),
      call(contracts.describePin, { arguments: { ...target, pinned: true } }),
      call(contracts.describeMarkRead, { arguments: target }),
      call(describeReport, { arguments: target }),
      call(describeForward, {
        arguments: { ...target, from_chat: "alpha:other" },
      }),
    ])
  );
  assert.ok(result._tag === "Success");
  const short = `#${createHash("sha256").update(contactId).digest("hex").slice(0, 12)}`;
  for (const { summary } of result.success) {
    assert.ok(!summary.includes(contactId), summary);
    assert.ok(summary.includes(`message ${short}`), summary);
  }
});

test("approval descriptions hide UUIDs even in supplied chat and member labels", async () => {
  const uuid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const person = { id: `@contact_${uuid}:example.org`, name: uuid };
  const target = {
    ...toAda,
    network: "Signal",
    to: uuid,
    recipients: `Group: ${uuid} (${person.id}), Ada`,
  };
  const { result } = await run(
    Effect.all([
      call(describeSend, { arguments: target }),
      call(describeMembers, { arguments: { ...target, add: [person] } }),
    ])
  );
  assert.ok(result._tag === "Success");
  for (const { summary } of result.success) {
    assert.ok(!summary.includes(uuid), summary);
    assert.match(summary, /a Signal contact/u);
    assert.match(summary, /Ada/u);
  }
});

test("WhatsApp numbers and X handles stay visible in send approvals", async () => {
  const whatsapp = recipientsOf({
    ...chatAt("room"),
    participants: [
      me,
      { id: "contact", name: "+15550100", phone: "+15550100" },
    ],
  });
  const x = recipientsOf({
    ...chatAt("room"),
    network: "X",
    participants: [me, { id: "contact", name: "Ada", username: "@ada" }],
  });
  const { result } = await run(
    Effect.all([
      call(describeSend, {
        arguments: { ...toAda, to: "+15550100", recipients: whatsapp },
      }),
      call(describeSend, {
        arguments: {
          ...toAda,
          network: "X",
          from: "@me (alpha:acc)",
          recipients: x,
        },
      }),
    ])
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.map(({ summary }) => summary),
    [
      'Send "hello" in "+15550100" on WhatsApp, seen by "+15550100", chat alpha:room. As "+15550199 (alpha:acc)"',
      'Send "hello" in "Ada" on X, seen by "Ada (@ada)", chat alpha:room. As "@me (alpha:acc)"',
    ]
  );
});

test("the hub as it ships refuses a write no backend carries before anybody is asked, and its line says so first", async () => {
  // Of each such write, a call the hub would run once one does.
  const cases = sending.filter((each) =>
    notCarried.some(({ spec }) => spec.id === each.id)
  );
  assert.equal(new Set(cases.map((each) => each.id)).size, notCarried.length);
  assert.equal(notCarried.length, 16);
  gate.clear();
  for (const each of cases) {
    each.allow();
  }
  const all = await run(
    Effect.all(cases.map((each) => Effect.result(each.write))),
    { ...asHarness, shipped: true }
  );
  assert.ok(all.result._tag === "Success");
  assert.deepEqual(
    all.result.success.map((each) =>
      each._tag === "Failure" &&
      each.failure instanceof contracts.NeedsAnotherRoute &&
      each.failure.reason.endsWith("in WhatsApp's own app, where that has it")
        ? `messages::${each.failure.operation}`
        : each
    ),
    cases.map((each) => each.id)
  );
  assert.deepEqual(gate.asked, []);
  assert.deepEqual(asked, []);
  const left = { arguments: ada };
  const { result } = await run(call(contracts.describeLeave, left), {
    shipped: true,
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.match(result.success.refused ?? "", /no backend of messages does/u);
  assert.match(
    result.success.summary,
    /^This will be refused: no backend of messages does this yet; .* in WhatsApp's own app, where that has it\. Leave the group/u
  );
});

test("deleting only the person's own copy, and a message without anything in it, are refused before anybody is asked", async () => {
  for (const [sent, why] of [
    [
      call(remove, { ...mineWhole, for_everyone: false }, fromSession),
      /own app deletes it for the person alone/u,
    ],
    [call(send, ada, fromSession), /needs a text or a file/u],
    [call(send, { ...ada, text: "" }, fromSession), /needs a text or a file/u],
  ] as const) {
    gate.clear();
    // oxlint-disable-next-line no-await-in-loop -- they share one gate.
    const { result } = await run<unknown, unknown>(sent, asHarness);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof CallFailed,
      JSON.stringify(result)
    );
    assert.equal(result.failure.code, "invalid_input");
    assert.match(result.failure.message, why);
    assert.deepEqual(gate.asked, []);
    assert.deepEqual(asked, []);
  }
});

test("the describe line says what a held write would do and who receives it, from its arguments alone", async () => {
  const account = { account: "alpha:acc", from: FROM, network: "WhatsApp" };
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
      call(describeRemove, { arguments: mineWhole }),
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
  const toAdaLine =
    'in "Ada" on WhatsApp, seen by "Ada (+15550100)", chat alpha:room. As "+15550199 (alpha:acc)"';
  const inAda =
    "in chat alpha:room (Ada, WhatsApp, from +15550199 (alpha:acc), seen by Ada (+15550100))";
  assert.deepEqual(
    lines.result.success.map((each) => each.summary),
    [
      `Send "hello" ${toAdaLine}`,
      `Send the file "a.png" ("image/png", 3 bytes) from "messages/photos/a.png" with the caption "look\\nhere" as an answer to message "m1" ${toAdaLine}`,
      `Delete the message "a private message", with a picture, sent ${MINE_AT.slice(0, 16).replace("T", " ")} UTC, for everyone ${toAdaLine}`,
      'Change the chat alpha:room (Ada, WhatsApp, from +15550199 (alpha:acc), seen by Ada (+15550100)): name "Dinner", messages no longer disappear',
      `Add Grace (grace), remove nobody ${inAda}`,
      'Create the group "Dinner" with Ada (ada) as account alpha:acc (+15550199) on WhatsApp, sending "welcome"',
      'Post a story as account alpha:acc (+15550199) on WhatsApp: the file "a.png" (image/png, 2.4 MB)',
      'Change the profile as account alpha:acc (+15550199) on WhatsApp: a new photo, the file "a.png" (image/png, 12.3 kB)',
      `Share the location 47.3779, 8.5403 ("HB") ${inAda}`,
      `Make Ada (ada) admins, and nobody plain members again, ${inAda}`,
      `Report message m1 to WhatsApp's moderators, ${inAda}`,
      "Forward message m1 of chat alpha:other to chat alpha:room (Ada, WhatsApp, from +15550199 (alpha:acc), seen by Ada (+15550100))",
    ]
  );
  assert.deepEqual(asked, []);
});

/**
 * One write others see: exactly the input a person would allow, and another just as valid that
 * differs from it, so an approval of the one is not an approval of the other.
 */
interface WriteCase {
  readonly id: string;
  readonly what: string;
  /** The person allows the first input in session s_1, which leaves the receipt it runs on. */
  readonly allow: () => void;
  /** The gate lets the first input through without the person's allow, which leaves none. */
  readonly letThrough: (mode: Exclude<Mode, "person_allows">) => void;
  /** The call with the first input, from session s_1. */
  readonly write: Effect.Effect<unknown, unknown, IIIWorker>;
  /** The call with the second input, from session s_1. */
  readonly changed: Effect.Effect<unknown, unknown, IIIWorker>;
  /** The first input stamped approved in mode full, as a call no gate held carries it. */
  readonly stamped: Effect.Effect<unknown, unknown, IIIWorker>;
}
const writeCase = <I>(
  what: string,
  spec: FunctionSpec<I, unknown, unknown>,
  input: I,
  other: I
): WriteCase => ({
  allow: () => {
    gate.allow(spec, input, "s_1");
  },
  changed: call(spec, other, fromSession),
  id: spec.id,
  letThrough: (mode) => {
    gate.decide(
      mode,
      "s_1",
      spec.id,
      Schema.encodeSync(spec.json.input)(input)
    );
  },
  stamped: call(spec, input, {
    metadata: { __harness_session: "s_1", approved: true, mode: "full" },
  }),
  what,
  write: call(spec, input, fromSession),
});
const asAda = { account: "alpha:acc", from: FROM, network: "WhatsApp" };
const adaNamed = { id: "ada", name: "Ada" };

const foundContact = async (query: string, contact: Person) => {
  const { result } = await run(
    call(contracts.peopleSearch, { account: asAda.account, query }),
    { contacts: [contact] }
  );
  assert.ok(result._tag === "Success");
  const [person] = result.success.people;
  assert.equal(person?.id, contact.id);
  return { ...asAda, person };
};

const startFound = async (
  input: Awaited<ReturnType<typeof foundContact>>,
  contact: Person
) => {
  gate.clear();
  gate.allow(contracts.chatsStart, input, "s_1");
  return await run(call(contracts.chatsStart, input, fromSession), {
    ...asHarness,
    contacts: [contact],
  });
};

const refusesLabel = async <I>(
  spec: FunctionSpec<I, unknown, unknown>,
  input: I
) => {
  gate.clear();
  // Send the original JSON from an older caller so the hub must decode it.
  const older = defineFunction({ ...spec, input: Schema.Json });
  const payload = Schema.decodeUnknownSync(Schema.Json)(input);
  gate.allow(older, payload, "s_1");
  const { result, events } = await run(
    call(older, payload, fromSession),
    asHarness
  );
  assert.deepEqual(gate.asked, []);
  assert.equal(gate.size, 1);
  assert.deepEqual(asked, []);
  assert.ok(events.some((event) => event.failure === "InvalidInput"));
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "invalid_input");
  assert.match(
    result.failure.message,
    /name and name_lookup from messages::people::search/u
  );
  assert.equal(Schema.is(spec.input)(input), false);
};

for (const field of ["to", "recipients"] as const) {
  test(`copying shown.${field} as a name leaves the block receipt untouched`, async () => {
    const { result } = await run(call(chatsGet, { chat: "alpha:signal" }));
    assert.ok(result._tag === "Success");
    const { chat: room, shown } = result.success;
    const name = shown[field];
    assert.ok(name !== undefined);
    await refusesLabel(peopleBlock, {
      account: room.account,
      blocked: true,
      from: shown.from,
      network: room.network,
      person: { id: signalUser, name },
    });
  });
}

test("a generated name with an id and no lookup leaves the start receipt untouched", async () => {
  await refusesLabel(contracts.chatsStart, {
    ...asAda,
    person: { id: contactId, name: "a contact" },
  });
});

test("matching the network ignores case and leaves the block receipt untouched", async () => {
  await refusesLabel(peopleBlock, {
    ...asAda,
    network: "signal",
    blocked: true,
    person: { id: signalUser, name: "a Signal contact" },
  });
});

for (const handle of [
  { phone: unnamedPhone },
  { email: "ada@example.org" },
  { username: "@ada" },
]) {
  test(`starting by ${Object.keys(handle)[0]} alone still asks for approval with a generated name`, async () => {
    gate.clear();
    const input = { ...asAda, person: { name: "a contact", ...handle } };
    gate.allow(contracts.chatsStart, input, "s_1");
    const { result } = await run(
      call(contracts.chatsStart, input, fromSession),
      asHarness
    );
    assert.deepEqual(gate.asked, [input]);
    assert.equal(gate.size, 0);
    assert.equal(result._tag, "Success");
    assert.equal(reached("::people::search"), 0);
    assert.equal(reached("::start"), 1);
  });
}

test("a clipped recipient label leaves the block receipt untouched", async () => {
  const id = "x".repeat(110);
  const name = recipientsOf({ ...chatAt("room"), participants: [{ id }] });
  assert.match(name, /^a WhatsApp contact \(x+… #[0-9a-f]{12}\)$/u);
  await refusesLabel(peopleBlock, {
    ...asAda,
    blocked: true,
    person: { id, name },
  });
});

const copied = { id: contactId, name: "a WhatsApp contact" };
test("a generated name later in a group leaves the creation receipt untouched", async () => {
  await refusesLabel(contracts.chatsCreate, {
    ...asAda,
    people: [adaNamed, copied],
    title: "Club",
  });
});

for (const spec of [chatsMembers, contracts.chatsAdmins]) {
  for (const field of ["add", "remove"]) {
    test(`a generated name in ${field} leaves the ${spec.id} receipt untouched`, async () => {
      await refusesLabel(spec, { ...ada, [field]: [adaNamed, copied] });
    });
  }
}

test("a real name outside the network's generated wording needs no lookup", async () => {
  const contact = { id: "family", name: "a family contact" };
  const input = { ...asAda, person: contact };
  gate.clear();
  gate.allow(peopleBlock, { ...input, blocked: true }, "s_1");
  const { result } = await run(
    call(peopleBlock, { ...input, blocked: true }, fromSession),
    {
      ...asHarness,
      contacts: [contact],
    }
  );
  assert.equal(result._tag, "Success");
  assert.equal(gate.size, 0);
  assert.equal(reached("::block"), 1);
});

test("a directory name identical to a generated label still routes with the lookup", async () => {
  const input = await foundContact(unnamedPhone, copied);
  assert.equal(input.person.name_lookup, unnamedPhone);
  const { result } = await startFound(input, copied);
  assert.equal(result._tag, "Success");
  assert.equal(gate.size, 0);
  assert.equal(reached("::start"), 1);
});

const approvalFor = async (id: string) => {
  const contact = { id, name: "Ada" };
  const input = await foundContact(contact.name, contact);
  const line = await run(call(contracts.describeStart, { arguments: input }));
  assert.ok(line.result._tag === "Success");
  const started = await startFound(input, contact);
  assert.equal(started.result._tag, "Success");
  assert.deepEqual(asked.find((each) => each.id.endsWith("::start"))?.input, {
    account: "acc",
    person: contact,
  });
  return line.result.success.summary;
};

test("a Matrix handle hides UUIDs in both the prefix and the contact id", async () => {
  const summary = await approvalFor(`@${signalId}_${contactId}:example.org`);
  assert.ok(!summary.includes(signalId), summary);
  assert.ok(!summary.includes(contactId), summary);
  assert.match(summary, /@#[a-f0-9]{12}_#[a-f0-9]{12}:example\.org/u);
});

test("approvals distinguish same-named contacts with case-distinct UUIDs", async () => {
  const lower = await approvalFor(contactId);
  const upper = await approvalFor(contactId.toUpperCase());
  assert.notEqual(lower, upper);
  assert.ok(!upper.toLowerCase().includes(contactId));
});

test("a long directory search fits the card and repeats the entire lookup", async () => {
  const query = `${"x".repeat(255)}🌙z`;
  const contact = { id: contactId, name: contactId };
  const input = await foundContact(query, contact);
  assert.deepEqual(input.person.name_lookup, [`${"x".repeat(255)}🌙`, "z"]);
  const started = await startFound(input, contact);
  assert.equal(started.result._tag, "Success", JSON.stringify(started.result));
  assert.deepEqual(
    asked.find((each) => each.id.endsWith("::people::search"))?.input,
    { account: "acc", query }
  );
  assert.equal(reached("::start"), 1);
  assert.ok(!eventText(started.events).includes(query));
});

for (const generated of [true, false]) {
  test(`a change from a ${generated ? "generated" : "real"} contact name refuses dispatch even when the words match`, async () => {
    const real = { id: contactId, name: "A Contact" };
    const unnamed = { id: contactId, name: contactId };
    const input = await foundContact(real.name, generated ? unnamed : real);
    const { result } = await startFound(input, generated ? real : unnamed);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasShown
    );
    assert.equal(result.failure.field, "person");
    assert.equal(
      result.failure.actual.toLowerCase(),
      result.failure.shown.toLowerCase()
    );
    assert.ok(wroteNothing());
  });
}

for (const [query, expected] of [
  [unnamedPhone, byPhone],
  [byName.name, byName],
] as const) {
  test(`starting a chat reuses the directory lookup for ${expected.id} without id search`, async () => {
    gate.clear();
    const { result } = await run(
      call(contracts.peopleSearch, { account: asAda.account, query })
    );
    assert.ok(result._tag === "Success");
    const [found] = result.success.people;
    assert.equal(found?.id, expected.id);
    assert.equal(
      found.name_lookup,
      expected === byPhone ? unnamedPhone : undefined
    );
    assert.ok(!found.name.includes(contactId));
    const input = { ...asAda, person: found };
    gate.allow(contracts.chatsStart, input, "s_1");
    const started = await run(
      call(contracts.chatsStart, input, fromSession),
      asHarness
    );
    assert.equal(
      started.result._tag,
      "Success",
      JSON.stringify(started.result)
    );
    const { name_lookup: _query, ...plain } = found;
    assert.deepEqual(asked.find((each) => each.id.endsWith("::start"))?.input, {
      account: "acc",
      person: plain,
    });
    assert.ok(!eventText(started.events).includes(query));
    assert.equal(reached("::start"), 1);
    assert.deepEqual(
      asked.find((each) => each.id.endsWith("::people::search"))?.input,
      { account: "acc", query }
    );
  });
}

test("a search result with only a UUID supplies a usable name for starting a chat", async () => {
  gate.clear();
  const { result } = await run(
    call(contracts.peopleSearch, { account: asAda.account, query: "@unlisted" })
  );
  assert.ok(result._tag === "Success");
  const [person] = result.success.people;
  assert.equal(person?.id, contactId);
  const input = {
    ...asAda,
    person,
  };
  gate.allow(contracts.chatsStart, input, "s_1");
  const started = await run(
    call(contracts.chatsStart, input, fromSession),
    asHarness
  );
  assert.equal(started.result._tag, "Success", JSON.stringify(started.result));
  assert.equal(person.name, "a contact");
  assert.equal(reached("::start"), 1);
  const wrong = {
    ...input,
    person: { ...input.person, id: contactId.toUpperCase() },
  };
  gate.allow(contracts.chatsStart, wrong, "s_1");
  const refused = await run(
    call(contracts.chatsStart, wrong, fromSession),
    asHarness
  );
  assert.ok(
    refused.result._tag === "Failure" &&
      refused.result.failure instanceof NotWhatWasShown &&
      refused.result.failure.field === "person"
  );
  assert.equal(reached("::start"), 0);
});

test("a phone number can be both the name and handle in a direct chat approval", async () => {
  const phone = "+15550100";
  const { result } = await run(
    call(contracts.describeStart, {
      arguments: { ...asAda, person: { name: phone, phone } },
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(
    result.success.summary,
    "Open a direct chat with +15550100 (+15550100) as account alpha:acc (+15550199) on WhatsApp"
  );
});

// Another account's id, the number beside another account's id, and another number beside its own.
for (const from of [
  "alpha:acc2",
  `${ME} (alpha:acc2)`,
  "+15550177 (alpha:acc)",
]) {
  test(`a write as an account naming ${JSON.stringify(from)} as its sender is refused, and nothing is sent`, async () => {
    gate.clear();
    const wrong = { ...asAda, from, person: adaNamed, text: "hi" };
    gate.allow(contracts.chatsStart, wrong, "s_1");
    const refused = await run(
      call(contracts.chatsStart, wrong, fromSession),
      asHarness
    );
    assert.ok(
      refused.result._tag === "Failure" &&
        refused.result.failure instanceof NotWhatWasShown &&
        refused.result.failure.field === "from",
      JSON.stringify(refused.result)
    );
    assert.equal(reached("::start"), 0);
  });
}

test("a write as an account naming it as its sender goes", async () => {
  gate.clear();
  const right = { ...asAda, person: adaNamed, text: "hi" };
  gate.allow(contracts.chatsStart, right, "s_1");
  const started = await run(
    call(contracts.chatsStart, right, fromSession),
    asHarness
  );
  assert.equal(started.result._tag, "Success", JSON.stringify(started.result));
  assert.equal(reached("::start"), 1);
});

/** The same direct chat with Ada through the other backend: what a write elsewhere shows. */
const adaOnBeta = { ...ada, chat: "beta:room" };
const sending: readonly WriteCase[] = [
  writeCase("a text", send, toAda, { ...toAda, text: "hello, and more" }),
  writeCase(
    "a file from storage",
    send,
    { ...ada, attachment: photo },
    { ...ada, attachment: photo, text: "look" }
  ),
  writeCase(
    "an edit",
    edit,
    { ...mine, text: "hi" },
    { ...mine, text: "hi there" }
  ),
  writeCase("an unsend", remove, mineWhole, {
    ...mineWhole,
    message: "m2",
  }),
  writeCase(
    "a reaction",
    react,
    { ...ada, message: "m1", reaction: "👍" },
    { ...ada, message: "m1", reaction: "🎉" }
  ),
  writeCase(
    "a member added",
    chatsMembers,
    { ...ada, add: [adaNamed] },
    { ...ada, remove: [adaNamed] }
  ),
  writeCase(
    "an admin made",
    contracts.chatsAdmins,
    { ...ada, add: [adaNamed] },
    { ...ada, remove: [adaNamed] }
  ),
  writeCase("leaving", chatsLeave, ada, adaOnBeta),
  writeCase(
    "a pin",
    pin,
    { ...ada, message: "m1", pinned: true },
    { ...ada, message: "m1", pinned: false }
  ),
  writeCase(
    "a poll",
    pollsCreate,
    { ...ada, choices: ["a", "b"], question: "?" },
    { ...ada, choices: ["a", "b", "c"], question: "?" }
  ),
  writeCase("a call", callsStart, ada, { ...ada, video: true }),
  writeCase(
    "a location",
    contracts.locationsShare,
    { ...ada, latitude: 47.3779, longitude: 8.5403 },
    { ...ada, latitude: 47.3779, longitude: 8.5403, name: "HB" }
  ),
  writeCase("a report", contracts.report, { ...ada, message: "m1" }, ada),
  writeCase(
    "a forward",
    contracts.forward,
    { ...ada, from_chat: "alpha:other", message: "m1" },
    { ...ada, from_chat: "alpha:other", message: "m2" }
  ),
  writeCase(
    "a group's new name",
    chatsUpdate,
    { ...ada, title: "Dinner" },
    { ...ada, title: "Lunch" }
  ),
  writeCase("a read receipt", markRead, ada, { ...ada, message: "m1" }),
  writeCase(
    "typing",
    typing,
    { ...ada, typing: true },
    { ...ada, typing: false }
  ),
  writeCase(
    "a new chat",
    contracts.chatsStart,
    { ...asAda, person: adaNamed, text: "hi" },
    { ...asAda, person: adaNamed, text: "hello" }
  ),
  writeCase(
    "a new group",
    contracts.chatsCreate,
    { ...asAda, people: [adaNamed], title: "Dinner" },
    { ...asAda, people: [adaNamed], title: "Lunch" }
  ),
  writeCase(
    "a block",
    peopleBlock,
    { ...asAda, blocked: true, person: adaNamed },
    { ...asAda, blocked: false, person: adaNamed }
  ),
  writeCase(
    "a profile photo",
    profileUpdate,
    { ...asAda, photo },
    { ...asAda, name: "Me", photo }
  ),
  writeCase(
    "a story",
    contracts.storiesPost,
    { ...asAda, attachment: photo },
    { ...asAda, attachment: photo, text: "look" }
  ),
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

test("the approval table covers every write marked as sending in the person's name", () => {
  assert.equal(markedSends.length, 21);
  assert.deepEqual(
    [...new Set(sending.map((each) => each.id))].toSorted(),
    markedSends.toSorted()
  );
});

/** How many times the backend function behind a hub write was reached. */
const written = (id: string) =>
  asked.filter((one) => one.id === id.replace("messages::", "messages-alpha::"))
    .length;

const NO_RECEIPT = ["hold", "allow_rule", "grant", "full"] as const;

// Every case below runs for every row, each on its own stand-ins: node runs a file's tests one at
// a time.
for (const each of sending) {
  const name = `${each.what} (${each.id})`;

  test(`${name} runs only on the person's approval of exactly that call, once`, async () => {
    gate.clear();
    const { result } = await run(
      Effect.gen(function* threeTimes() {
        const unapproved = yield* Effect.result(each.write);
        const writtenBefore = written(each.id);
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
    assert.equal(written(each.id), 1);
  });

  test(`${name} is refused when a hold, an allow rule, a grant or mode full let it through, none the person's allow`, async () => {
    const { result } = await run(
      // One mode after another: each clears the gate the last one decided.
      Effect.all(
        NO_RECEIPT.map((mode) =>
          Effect.sync(() => {
            gate.clear();
            each.letThrough(mode);
          }).pipe(
            Effect.andThen(Effect.result(each.write)),
            Effect.map((one) => [mode, reasonOf(one)] as const)
          )
        )
      ),
      asHarness
    );
    assert.ok(result._tag === "Success");
    assert.deepEqual(
      result.success,
      NO_RECEIPT.map((mode) => [mode, "not_allowed"])
    );
    assert.ok(wroteNothing());
    // Under a rules guard that lets every call through, stamped approved: still no receipt.
    const stamped = await run(each.stamped, { ...asHarness, guarded: true });
    assert.equal(reasonOf(stamped.result), "not_allowed");
    assert.ok(wroteNothing());
  });

  test(`${name} with other arguments than the person allowed is refused, and the allow is kept`, async () => {
    gate.clear();
    each.allow();
    const { result } = await run(each.changed, asHarness);
    assert.equal(reasonOf(result), "arguments_changed", JSON.stringify(result));
    assert.equal(gate.size, 1);
    assert.ok(wroteNothing());
  });

  test(`${name} not made by the harness is refused, even with its session stamp and an approval`, async () => {
    gate.clear();
    each.allow();
    // Another worker by name, then a call the engine names no caller for.
    const fromWorker = await run(each.write, { caller: "some-worker" });
    assert.equal(reasonOf(fromWorker.result), "not_through_harness");
    assert.ok(wroteNothing());
    const unnamed = await run(each.write);
    assert.equal(reasonOf(unnamed.result), "caller_unnamed");
    assert.ok(wroteNothing());
    assert.equal(gate.size, 1);
  });
}

test("messages::chats::get gives what a write in the chat shows, who receives it included", async () => {
  const direct = await run(call(chatsGet, { chat: "alpha:room" }));
  assert.ok(direct.result._tag === "Success");
  assert.deepEqual(direct.result.success.shown, {
    from: FROM,
    network: ada.network,
    recipients: ada.recipients,
    to: ada.to,
  });
  const own = await run(call(chatsGet, { chat: "alpha:self" }));
  assert.ok(own.result._tag === "Success");
  assert.equal(own.result.success.shown.recipients, ALONE);
});

test("a write that shows another person of the same name, by handle, is refused, and nothing is sent", async () => {
  gate.clear();
  const otherAda = { ...toAda, recipients: "Ada (+15550101)" };
  gate.allow(send, otherAda, "s_1");
  const { result } = await run(call(send, otherAda, fromSession), asHarness);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasShown
  );
  assert.equal(result.failure.field, "recipients");
  // Ids only in the message: no name or number reaches a wide event.
  assert.ok(!result.failure.message.includes("+1555"));
  assert.ok(!result.failure.message.includes("Ada"));
  // The approval comes first, so the person's allow is spent on the refused call.
  assert.equal(gate.size, 0);
  assert.ok(wroteNothing());
});

test("a file is read from storage and handed to the backend as bytes, with the name and type the call shows", async () => {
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
      account: "acc",
      chat: "room",
      text: "look",
    }
  );
});

/** A file that is not the one approved, or not allowed out, and what it is refused with. */
const badFiles = [
  {
    attachment: {
      ...photo,
      file: { ...photo.file, bucket: "private", key: "secret.png" },
    },
    field: undefined,
    refused: Refused,
    what: "a file outside the buckets MESSAGES_FILE_BUCKETS names",
  },
  {
    attachment: { ...photo, size_bytes: 4 },
    field: "attachment.size_bytes",
    refused: NotWhatWasShown,
    what: "a file not the size the call shows",
  },
  {
    attachment: { ...photo, mime_type: "image/jpeg" },
    field: "attachment.mime_type",
    refused: NotWhatWasShown,
    what: "a file not the type the call shows",
  },
  {
    attachment: { ...photo, file: { ...photo.file, etag: etagOf("BAUG") } },
    field: "attachment.file.etag",
    refused: NotWhatWasShown,
    what: "another object of the same size under the key the call names",
  },
  {
    attachment: {
      ...photo,
      file: { ...photo.file, etag: etagOf("AQID").toUpperCase() },
    },
    field: "attachment.file.etag",
    refused: NotWhatWasShown,
    what: "an etag that differs only in case, as opaque etags may",
  },
  {
    attachment: {
      ...photo,
      file: { ...photo.file, key: "photos/swapped.png" },
    },
    field: "attachment.file.etag",
    refused: NotWhatWasShown,
    what: "an object replaced between its metadata and its bytes",
  },
] as const;
for (const each of badFiles) {
  test(`${each.what} is refused after the approval, which is spent, and nothing is sent`, async () => {
    gate.clear();
    const input = { ...ada, attachment: each.attachment };
    gate.allow(send, input, "s_1");
    const { result } = await run(call(send, input, fromSession), asHarness);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof each.refused,
      JSON.stringify(result)
    );
    assert.equal(
      Predicate.hasProperty(result.failure, "field")
        ? result.failure.field
        : undefined,
      each.field
    );
    // Ids only in the message: the bucket and key, never a type or an etag.
    assert.ok(!result.failure.message.includes("image/"));
    assert.ok(!result.failure.message.includes(etagOf("BAUG")));
    assert.equal(gate.size, 0);
    assert.ok(wroteNothing());
  });
}

test("with no bucket named in the hub's environment, no file is sent, and the refusal names the variable", async () => {
  gate.clear();
  const input = { ...ada, attachment: photo };
  gate.allow(send, input, "s_1");
  const { result } = await run(call(send, input, fromSession), {
    ...asHarness,
    buckets: { attachments: Option.none(), sendFrom: [] },
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof Refused,
    JSON.stringify(result)
  );
  assert.ok(result.failure.reason.includes("MESSAGES_FILE_BUCKETS"));
  assert.equal(gate.size, 0);
  assert.ok(wroteNothing());
});

test("messages::files::get says what storage has for a file, as a write passes it", async () => {
  const { result } = await run(call(contracts.filesGet, photo.file));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    file: photo.file,
    mime_type: photo.mime_type,
    size_bytes: photo.size_bytes,
  });
  const outside = await run(
    call(contracts.filesGet, { bucket: "private", key: "secret.png" })
  );
  assert.ok(
    outside.result._tag === "Failure" &&
      outside.result.failure instanceof Refused,
    JSON.stringify(outside.result)
  );
});

test("an attachment is put into storage, and the answer says where and at which etag, never its bytes", async () => {
  const { result } = await run(
    call(attachmentsGet, { attachment: "alpha:mxc://file" }),
    { everyNetwork: true }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const key = `attachments/${createHash("sha256").update("alpha:mxc://file").digest("hex")}`;
  assert.deepEqual(result.success, {
    attachment: "alpha:mxc://file",
    file: { bucket: "messages", etag: etagOf("AQIDBA=="), key },
    mime_type: "image/jpeg",
    size_bytes: 4,
  });
  assert.equal(stored.get(`messages/${key}`)?.body, "AQIDBA==");
  // The backend is asked for no more than the hub moves (mostFileMegabytes).
  assert.deepEqual(asked, [
    {
      id: "messages-alpha::attachments::get",
      input: { attachment: "mxc://file", most_bytes: 10 * 1_048_576 },
    },
  ]);
});

test("what attachments::get answers is what a send of that file passes, and it goes out", async () => {
  gate.clear();
  const { result: fetched } = await run(
    // As an agent does: the message, then the file in it.
    Effect.andThen(
      call(contracts.get, { chat: "alpha:room", message: "m1" }),
      call(attachmentsGet, { attachment: "alpha:mxc://file" })
    )
  );
  assert.ok(fetched._tag === "Success", JSON.stringify(fetched));
  const { file, mime_type, size_bytes } = fetched.success;
  const input = {
    ...ada,
    attachment: { file, file_name: "photo.jpg", mime_type, size_bytes },
  };
  gate.allow(send, input, "s_1");
  const { result } = await run(call(send, input, fromSession), asHarness);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(written("messages::send"), 1);
});

test("with no bucket named for received files, attachments::get refuses before asking the backend", async () => {
  const { result } = await run(
    call(attachmentsGet, { attachment: "alpha:mxc://file" }),
    { buckets: { attachments: Option.none(), sendFrom: ["messages"] } }
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof Refused,
    JSON.stringify(result)
  );
  assert.ok(result.failure.reason.includes("MESSAGES_ATTACHMENTS_BUCKET"));
  assert.deepEqual(asked, []);
});

test("the sweep deletes received files older than attachmentHours, every page of them, and nothing else", async () => {
  const longAgo = "2020-01-01T00:00:00Z";
  const old = Array.from(
    { length: 1001 },
    (_, index) => `messages/attachments/old-${String(index).padStart(4, "0")}`
  );
  for (const each of old) {
    stored.set(each, storedAt("AQID", "image/png", longAgo));
  }
  stored.set("messages/attachments/fresh", storedAt("AQID", "image/png"));
  stored.set("messages/photos/old.png", storedAt("AQID", "image/png", longAgo));
  stored.set("private/attachments/old", storedAt("AQID", "image/png", longAgo));
  const { result } = await run(call(sweep.spec, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.ran, true);
  assert.deepEqual(
    old.filter((each) => stored.has(each)),
    []
  );
  assert.ok(stored.has("messages/attachments/fresh"));
  assert.ok(stored.has("messages/photos/old.png"));
  assert.ok(stored.has("private/attachments/old"));
  assert.ok(stored.has("messages/photos/a.png"));
});

test("the sweep runs every hour on iii's cron", () => {
  assert.equal(sweep.conversion.expression, "0 0 * * * *");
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
for (const each of elsewhereCases) {
  test(`${each.what} is refused by the hub, naming the route that does it`, async () => {
    const { result } = await run(each.write);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotSupported,
      JSON.stringify(result)
    );
    assert.equal(result.failure.route, "another_route");
    assert.ok(result.failure.reason.startsWith(ROUTE_LEAD.another_route));
    assert.deepEqual(asked, []);
  });
}

test("who receives a write goes unsaid only in the person's own chat: elsewhere leaving it out is refused, and nothing is sent", async () => {
  gate.clear();
  const { recipients: _recipients, ...unsaid } = toAda;
  gate.allow(send, unsaid, "s_1");
  const { result } = await run(call(send, unsaid, fromSession), asHarness);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasShown,
    JSON.stringify(result)
  );
  assert.equal(result.failure.field, "recipients");
  assert.ok(wroteNothing());
  const { recipients: _alone, ...own } = named("alpha:self");
  const note = { ...own, text: "a note" };
  gate.allow(send, note, "s_1");
  const noted = await run(call(send, note, fromSession), asHarness);
  assert.ok(noted.result._tag === "Success", JSON.stringify(noted.result));
  assert.equal(reached("::send"), 1);
});
