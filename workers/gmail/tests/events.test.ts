// New and changed mail, from the poll to the event, against a stand-in for connect and Gmail: where
// a first look starts, what each event carries, and what happens when Gmail's history is gone or an
// account name now means another mailbox. The loop around it is changes()'s own, tested there.
import assert from "node:assert/strict";

import { getAccount, listAccounts, request } from "connect/contracts";
import type { AccountWithId } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Fiber, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import {
  call,
  eventText,
  implement,
  memoryState,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type { IIIWorker, ObserverFilter } from "iii-effect";
import { notify } from "notify/contracts";
import { test } from "vitest";

import {
  messageChanged,
  MessageReceived,
  messageReceived,
} from "../src/contracts.ts";
import { changedEvents, receivedEvents } from "../src/events.ts";
import { settings } from "../src/settings.ts";
import { account, ok, refused } from "./harness.ts";

const ME = "/gmail/v1/users/me";
type Gmail = (sent: Sent & { readonly account: string }) => Answer;

/** When every message here arrived, unless a test says otherwise. */
const AT = "2026-12-24T08:00:00.000Z";
const TIME_ONLY = { fields: "internalDate,labelIds", format: "minimal" };
/** What Gmail answers when asked for a message's time; undefined for any other request. */
const timeAt = (path: string): Answer | undefined =>
  path.startsWith(`${ME}/messages/`)
    ? ok({ internalDate: String(Date.parse(AT)), labelIds: ["INBOX"] })
    : undefined;

const mailbox = (
  gmail: Gmail,
  options: {
    readonly accounts?: AccountWithId[];
    readonly eventAccounts?: readonly string[];
    /** What the observers of either event filter on. */
    readonly filters?: ObserverFilter;
    /** In place of the time every message arrived at. */
    readonly message?: (path: string) => Answer | undefined;
  } = {}
) => {
  const messageAt = options.message ?? timeAt;
  const accounts = options.accounts ?? [account("work")];
  const sent: Sent[] = [];
  const raised: { readonly event: string; readonly input: unknown }[] = [];
  const events: WideEvent[] = [];
  const told: (typeof notify.input.Type)[] = [];
  const connect = serve(
    implement(notify, (notice) =>
      Effect.sync(() => {
        told.push(notice);
        return { chat: "own", message: "n1" };
      })
    ),
    implement(listAccounts, () => Effect.succeed({ accounts })),
    implement(getAccount, ({ account: name }) =>
      Effect.sync(() => {
        const found = accounts.find((each) => each.account === name);
        assert.ok(found);
        return found;
      })
    ),
    implement(request, (given) =>
      Effect.sync(() => {
        const input = asSent(given);
        const named = input.account ?? "work";
        sent.push(input);
        return {
          account: named,
          ...(messageAt(input.path) ?? gmail({ ...input, account: named })),
        };
      })
    )
  );
  const layer = Layer.mergeAll(receivedEvents.layer, changedEvents.layer).pipe(
    Layer.provide(
      settings.of({
        dueLimit: 1000,
        eventAccounts: options.eventAccounts ?? [],
        eventAttempts: 5,
        keepFinishedDays: 30,
        maxAttachmentMegabytes: 10,
        maxBodyChars: 20_000,
        maxMessageMegabytes: 25,
        pollSeconds: 30,
        searchLimit: 20,
      })
    ),
    Layer.provideMerge(connect),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) =>
          made.functionId === messageReceived.id ||
          made.functionId === messageChanged.id
            ? Effect.tap(proceed, () =>
                Effect.sync(() => {
                  raised.push({ event: made.functionId, input: made.payload });
                })
              )
            : proceed,
        observed: () => true,
        ...(options.filters !== undefined && {
          observers: () => [options.filters ?? {}],
        }),
        onEvent: (event) => {
          events.push(event);
        },
        state: memoryState(),
      })
    )
  );
  return {
    accounts,
    events,
    raised,
    told,
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(effect.pipe(Effect.provide(layer))),
    /** The same on a clock that moves only when the test moves it, the worker's pauses included. */
    runOnTestClock: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(
        effect.pipe(
          Effect.provide(layer.pipe(Layer.provideMerge(TestClock.layer())))
        )
      ),
    sent,
  };
};

const readReceived = Schema.decodeUnknownSync(MessageReceived);

const profile = (historyId: string) =>
  ok({
    emailAddress: "work@example.com",
    historyId,
    messagesTotal: 3,
    threadsTotal: 2,
  });

const ref = (id: string, labelIds?: readonly string[]) => {
  const bare = { id, threadId: `t-${id}` };
  return labelIds === undefined ? bare : { ...bare, labelIds };
};

test("the first look starts from now, then each message that arrives is one event", async () => {
  const { raised, run, sent } = mailbox(({ path }) =>
    path === `${ME}/profile`
      ? profile("100")
      : ok({
          history: [
            {
              id: "101",
              messagesAdded: [{ message: ref("m1", ["UNREAD", "INBOX"]) }],
            },
            {
              id: "102",
              messagesAdded: [
                { message: ref("m2", ["SPAM", "UNREAD"]) },
                { message: ref("m3", ["Label_7", "UNREAD"]) },
              ],
            },
            // The person's own writing: a draft being saved, and a message they sent.
            { id: "103", messagesAdded: [{ message: ref("m4", ["DRAFT"]) }] },
            { id: "104", messagesAdded: [{ message: ref("m5", ["SENT"]) }] },
            // Sent to themselves: it did arrive.
            {
              id: "105",
              messagesAdded: [{ message: ref("m6", ["SENT", "INBOX"]) }],
            },
          ],
          historyId: "110",
        })
  );
  const [first, second] = await run(
    Effect.all([call(receivedEvents.spec, {}), call(receivedEvents.spec, {})])
  );
  assert.equal(first.emitted, 0);
  assert.equal(second.emitted, 4);
  assert.deepEqual(
    raised.map(({ event, input }) => ({ event, input })),
    [
      {
        event: messageReceived.id,
        input: {
          account: "work",
          at: AT,
          event_id: "work/m1/101",
          label_ids: ["UNREAD", "INBOX"],
          message_id: "m1",
          place: "inbox",
          thread_id: "t-m1",
        },
      },
      {
        event: messageReceived.id,
        input: {
          account: "work",
          at: AT,
          event_id: "work/m2/102",
          label_ids: ["SPAM", "UNREAD"],
          message_id: "m2",
          place: "spam",
          thread_id: "t-m2",
        },
      },
      {
        event: messageReceived.id,
        input: {
          account: "work",
          at: AT,
          event_id: "work/m3/102",
          label_ids: ["Label_7", "UNREAD"],
          message_id: "m3",
          place: "elsewhere",
          thread_id: "t-m3",
        },
      },
      {
        event: messageReceived.id,
        input: {
          account: "work",
          at: AT,
          event_id: "work/m6/105",
          label_ids: ["SENT", "INBOX"],
          message_id: "m6",
          place: "inbox",
          thread_id: "t-m6",
        },
      },
    ]
  );
  assert.deepEqual(
    sent.map(({ path, query }) => ({ path, query })),
    [
      // Not whose mailbox it is, nor anything of a message but its ids and labels.
      { path: `${ME}/profile`, query: { fields: "historyId" } },
      {
        path: `${ME}/history`,
        query: {
          fields:
            "historyId,nextPageToken,history(id,labelsAdded(labelIds,message(id,labelIds,threadId)),labelsRemoved(labelIds,message(id,labelIds,threadId)),messagesAdded(message(id,labelIds,threadId)),messagesDeleted(message(id,labelIds,threadId)))",
          historyTypes: "messageAdded",
          maxResults: "25",
          startHistoryId: "100",
        },
      },
      // Only a time and the labels, for each message that arrived: never its first words.
      ...["m1", "m2", "m3", "m6"].map((id) => ({
        path: `${ME}/messages/${id}`,
        query: TIME_ONLY,
      })),
    ]
  );
});

test("where agents use Google's tools, what Google thinks of a mail stays out, and whoever waits for it is said", async () => {
  const onTools = { ...account("work"), agents_use: "tools" as const };
  const { raised, run, told } = mailbox(
    ({ path }) =>
      path === `${ME}/profile`
        ? profile("100")
        : ok({
            history: [
              {
                id: "101",
                messagesAdded: [
                  {
                    message: {
                      id: "m1",
                      labelIds: [
                        "INBOX",
                        "IMPORTANT",
                        "CATEGORY_UPDATES",
                        "L1",
                      ],
                      threadId: "t1",
                    },
                  },
                ],
              },
              {
                id: "102",
                labelsAdded: [
                  {
                    labelIds: ["IMPORTANT"],
                    message: { id: "m2", threadId: "t2" },
                  },
                  {
                    labelIds: ["IMPORTANT", "L1"],
                    message: { id: "m3", threadId: "t3" },
                  },
                ],
              },
            ],
            historyId: "102",
          }),
    {
      accounts: [onTools],
      filters: { "input.label_ids": { $contains: "IMPORTANT" } },
    }
  );
  await run(
    Effect.all([
      call(receivedEvents.spec, {}),
      call(changedEvents.spec, {}),
    ]).pipe(Effect.repeat({ times: 2 }))
  );
  const said = JSON.stringify(raised);
  assert.ok(raised.length > 0);
  assert.ok(!/IMPORTANT|CATEGORY_/u.test(said), said);
  assert.ok(said.includes('"L1"') && said.includes('"m3"'));
  // Relabelled by Google alone: nothing is left to say of it.
  assert.ok(!said.includes('"m2"'));
  // Once for each of the two events, however often it looks.
  assert.equal(told.length, 2);
  assert.match(told[0]?.details ?? "", /label of your own/u);
});

test("choosing tools during a look removes Gmail's importance and category labels from that look", async () => {
  const accounts: AccountWithId[] = [account("work")];
  const { raised, run } = mailbox(
    ({ path }) => {
      if (path === `${ME}/profile`) {
        return profile("100");
      }
      accounts[0] = { ...account("work"), agents_use: "tools" };
      return ok({
        history: [
          {
            id: "101",
            messagesAdded: [
              {
                message: ref("m1", [
                  "INBOX",
                  "IMPORTANT",
                  "CATEGORY_SOCIAL",
                  "L1",
                ]),
              },
            ],
          },
        ],
        historyId: "101",
      });
    },
    { accounts }
  );
  await run(call(receivedEvents.spec, {}).pipe(Effect.repeat({ times: 1 })));
  assert.equal(raised.length, 1);
  assert.deepEqual(readReceived(raised[0]?.input).label_ids, ["INBOX", "L1"]);
});

test("an unreadable choice at the end of a look leaves its changes for the next look", async () => {
  const accounts: AccountWithId[] = [account("work")];
  const { raised, run } = mailbox(
    ({ path }) => {
      if (path === `${ME}/profile`) {
        return profile("100");
      }
      if (accounts[0]?.agents_use === undefined) {
        accounts[0] = { ...account("work"), agents_use: "unknown" };
      }
      return ok({
        history: [
          {
            id: "101",
            labelsAdded: [
              { labelIds: ["IMPORTANT", "L1"], message: ref("m1", []) },
            ],
          },
        ],
        historyId: "101",
      });
    },
    { accounts }
  );
  await run(
    Effect.gen(function* looks() {
      yield* call(changedEvents.spec, {});
      yield* call(changedEvents.spec, {}).pipe(Effect.flip);
      assert.deepEqual(raised, []);
      accounts[0] = { ...account("work"), agents_use: "tools" };
      yield* call(changedEvents.spec, {});
    })
  );
  assert.equal(raised.length, 1);
  assert.doesNotMatch(JSON.stringify(raised), /IMPORTANT/u);
});

test("while connect cannot say how agents reach the account, nothing is handed on and nothing is lost", async () => {
  const accounts: AccountWithId[] = [
    { ...account("work"), agents_use: "unknown" },
  ];
  const { raised, run } = mailbox(
    ({ path }) =>
      path === `${ME}/profile`
        ? profile("100")
        : ok({
            history: [
              { id: "101", messagesAdded: [{ message: ref("m1", ["INBOX"]) }] },
            ],
            historyId: "101",
          }),
    { accounts }
  );
  await run(
    Effect.gen(function* looks() {
      // The look fails, so that it is made again from where it was.
      const failure = yield* call(receivedEvents.spec, {}).pipe(Effect.flip);
      assert.match(JSON.stringify(failure), /try again/u);
      assert.deepEqual(raised, []);
      accounts.splice(0, 1, account("work"));
      // The first look says where to start from; what came since is the second one's.
      yield* call(receivedEvents.spec, {}).pipe(Effect.repeat({ times: 1 }));
    })
  );
  assert.equal(raised.length, 1);
});

test("a message read, archived and deleted is an event each, a draft being written none", async () => {
  const { raised, run } = mailbox(({ path }) =>
    path === `${ME}/profile`
      ? profile("100")
      : ok({
          history: [
            {
              id: "101",
              labelsAdded: [
                { labelIds: ["STARRED"], message: ref("m1", ["STARRED"]) },
              ],
              labelsRemoved: [
                { labelIds: ["UNREAD", "INBOX"], message: ref("m1") },
              ],
            },
            { id: "102", messagesDeleted: [{ message: ref("m1") }] },
            {
              id: "103",
              labelsAdded: [
                { labelIds: ["Label_7"], message: ref("m9", ["DRAFT"]) },
              ],
            },
          ],
          historyId: "110",
        })
  );
  await run(
    Effect.all([call(changedEvents.spec, {}), call(changedEvents.spec, {})])
  );
  assert.deepEqual(raised, [
    {
      event: messageChanged.id,
      input: {
        account: "work",
        event_id: "work/m1/101",
        kind: "relabelled",
        labels_added: ["STARRED"],
        labels_removed: ["UNREAD", "INBOX"],
        message_id: "m1",
        thread_id: "t-m1",
      },
    },
    {
      event: messageChanged.id,
      input: {
        account: "work",
        event_id: "work/m1/102",
        kind: "deleted",
        labels_added: [],
        labels_removed: [],
        message_id: "m1",
        thread_id: "t-m1",
      },
    },
  ]);
});

test("a message deleted since is no event, and one the history gives no labels has its own", async () => {
  const { raised, run } = mailbox(
    ({ path }) =>
      path === `${ME}/profile`
        ? profile("100")
        : ok({
            history: [
              {
                id: "101",
                messagesAdded: [
                  { message: ref("gone") },
                  { message: ref("bare") },
                  { message: ref("draft") },
                ],
              },
            ],
            historyId: "110",
          }),
    {
      message: (path) => {
        if (path === `${ME}/messages/gone`) {
          return refused(404, "Not Found");
        }
        return path === `${ME}/messages/draft`
          ? ok({ internalDate: "0", labelIds: ["DRAFT"] })
          : timeAt(path);
      },
    }
  );
  const [, second] = await run(
    Effect.all([call(receivedEvents.spec, {}), call(receivedEvents.spec, {})])
  );
  assert.equal(second.emitted, 1);
  assert.deepEqual(raised[0]?.input, {
    account: "work",
    at: AT,
    event_id: "work/bare/101",
    label_ids: ["INBOX"],
    message_id: "bare",
    place: "inbox",
    thread_id: "t-bare",
  });
});

test("a time that cannot be read, or lies before 1970, holds no message back", async () => {
  const times: ReadonlyMap<string, string> = new Map([
    ["old", "-86400000"],
    ["odd", "never"],
  ]);
  const { raised, run } = mailbox(
    ({ path }) =>
      path === `${ME}/profile`
        ? profile("100")
        : ok({
            history: [
              {
                id: "101",
                messagesAdded: ["old", "odd", "good"].map((id) => ({
                  message: ref(id, ["INBOX"]),
                })),
              },
            ],
            historyId: "110",
          }),
    {
      message: (path) => {
        const internalDate = times.get(path.slice(`${ME}/messages/`.length));
        return internalDate === undefined
          ? timeAt(path)
          : ok({ internalDate, labelIds: ["INBOX"] });
      },
    }
  );
  await run(
    Effect.all([call(receivedEvents.spec, {}), call(receivedEvents.spec, {})])
  );
  assert.deepEqual(
    raised.map(({ input }) => {
      const { at, message_id } = readReceived(input);
      return { at, message_id };
    }),
    [
      { at: "1969-12-31T00:00:00.000Z", message_id: "old" },
      { at: undefined, message_id: "odd" },
      { at: AT, message_id: "good" },
    ]
  );
});

/** Messages as Gmail's history mostly gives them: the ids alone. */
const added = (ids: readonly string[]) =>
  ids.map((id) => ({ message: ref(id) }));

test("records of more messages than one look reads are finished by the next ones, each with its labels and time", async () => {
  const first = Array.from({ length: 5 }, (_, n) => `a${n}`);
  const large = Array.from({ length: 40 }, (_, n) => `b${n}`);
  // Only the records after the id asked for.
  // Gmail lists a record's messages in another order each time, and leaves out some already read.
  let asked = 0;
  const shuffled = (ids: readonly string[]) => {
    asked += 1;
    return asked === 1 ? ids : ids.slice(5).toReversed();
  };
  const records = () => [
    { id: "101", messagesAdded: added(first) },
    { id: "102", messagesAdded: added(shuffled(large)) },
  ];
  const { raised, runOnTestClock, sent } = mailbox(({ path, query }) =>
    path === `${ME}/profile`
      ? profile("100")
      : ok({
          history: records().filter(
            ({ id }) => Number(id) > Number(query?.startHistoryId)
          ),
          historyId: "110",
        })
  );
  const read = () =>
    sent.filter(({ path }) => path.startsWith(`${ME}/messages/`)).length;
  const reads = (n: number) =>
    waitFor(`message request ${n}`, () => read() >= n);
  const lookReading = (before: number, size: number) =>
    Effect.gen(function* oneLook() {
      const look = yield* Effect.forkChild(call(receivedEvents.spec, {}));
      // Each message's request, then the pause before the next one.
      for (let n = 1; n < size; n += 1) {
        yield* reads(before + n);
        yield* TestClock.adjust("500 millis");
      }
      const { emitted, more } = yield* Fiber.join(look);
      return { emitted, more };
    });
  const looks = await runOnTestClock(
    call(receivedEvents.spec, {}).pipe(
      Effect.andThen(
        Effect.all([
          lookReading(0, 20),
          lookReading(20, 20),
          lookReading(40, 5),
        ])
      )
    )
  );
  assert.deepEqual(looks, [
    { emitted: 20, more: true },
    { emitted: 20, more: true },
    { emitted: 5, more: false },
  ]);
  assert.equal(read(), 45);
  const received = raised.map(({ input }) => readReceived(input));
  assert.deepEqual(
    received.map(({ message_id }) => message_id).toSorted(),
    [...first, ...large].toSorted()
  );
  assert.ok(received.every(({ at, place }) => at === AT && place === "inbox"));
});

test("a long history is read on from its last record, and an empty page by its token", async () => {
  const pages = new Map([
    [
      "100/",
      ok({
        history: [{ id: "101", messagesAdded: [{ message: ref("m1") }] }],
        historyId: "200",
        nextPageToken: "p2",
      }),
    ],
    ["101/", ok({ historyId: "200", nextPageToken: "p3" })],
    [
      "101/p3",
      ok({
        history: [{ id: "150", messagesAdded: [{ message: ref("m2") }] }],
        historyId: "200",
      }),
    ],
    ["200/", ok({ historyId: "200" })],
  ]);
  const { raised, run, sent } = mailbox(({ path, query }) => {
    if (path === `${ME}/profile`) {
      return profile("100");
    }
    const answer = pages.get(
      `${query?.startHistoryId ?? ""}/${query?.pageToken ?? ""}`
    );
    assert.ok(answer);
    return answer;
  });
  const looks = await run(
    Effect.all(Array.from({ length: 5 }, () => call(receivedEvents.spec, {})))
  );
  assert.deepEqual(
    looks.map(({ emitted, more }) => ({ emitted, more })),
    [
      { emitted: 0, more: false },
      { emitted: 1, more: true },
      { emitted: 0, more: true },
      { emitted: 1, more: false },
      { emitted: 0, more: false },
    ]
  );
  assert.equal(raised.length, 2);
  assert.equal(sent.at(-1)?.query?.startHistoryId, "200");
});

test("history Gmail no longer has starts again from now, and says so", async () => {
  const { raised, run } = mailbox(({ path }) =>
    path === `${ME}/profile` ? profile("100") : refused(404, "Not Found")
  );
  const [, second] = await run(
    Effect.all([call(receivedEvents.spec, {}), call(receivedEvents.spec, {})])
  );
  assert.equal(second.looks?.[0]?.restarted, "token_dropped");
  assert.deepEqual(raised, []);
});

test("an account name given to another mailbox starts from now instead of reading its past", async () => {
  const { accounts, raised, run, sent } = mailbox(({ path }) =>
    path === `${ME}/profile`
      ? profile("9000")
      : ok({
          history: [{ id: "9001", messagesAdded: [{ message: ref("old") }] }],
          historyId: "9001",
        })
  );
  const second = await run(
    Effect.gen(function* renamed() {
      yield* call(receivedEvents.spec, {});
      accounts[0] = {
        ...account("work"),
        identity: { id: "someone-else", name: "other@example.com" },
      };
      return yield* call(receivedEvents.spec, {});
    })
  );
  assert.equal(second.looks?.[0]?.restarted, "account_changed");
  assert.deepEqual(raised, []);
  assert.deepEqual(
    sent.map(({ path }) => path),
    [`${ME}/profile`, `${ME}/profile`]
  );
});

/** The account "work" as it is connected for the first or the second time. */
const connectedAs = (serial: number): AccountWithId => ({
  ...account("work"),
  account_id: `00000000-0000-4000-8000-00000000000${serial}`,
  connected_at: `2026-12-0${serial}T00:00:00.000Z`,
});

test("an account removed and connected again starts from now, though it is the same person at Google", async () => {
  const { accounts, raised, run } = mailbox(
    ({ path }) =>
      path === `${ME}/profile`
        ? profile("9000")
        : ok({
            history: [{ id: "9001", messagesAdded: [{ message: ref("old") }] }],
            historyId: "9001",
          }),
    { accounts: [connectedAs(1)] }
  );
  const { owners, second } = await run(
    Effect.gen(function* removedAndBack() {
      yield* call(receivedEvents.spec, {});
      accounts[0] = connectedAs(2);
      const looked = yield* call(receivedEvents.spec, {});
      yield* call(receivedEvents.spec, {});
      return {
        owners: yield* receivedEvents.kept.owners,
        second: looked,
      };
    })
  );
  assert.equal(second.looks?.[0]?.restarted, "account_changed");
  assert.deepEqual(raised, []);
  assert.deepEqual(
    owners.map(({ account_id }) => account_id),
    [connectedAs(2).account_id]
  );
});

test("a look that reads the history keeps whose the cursor is, so a removal finds it", async () => {
  const { raised, run } = mailbox(
    ({ path }) =>
      path === `${ME}/profile`
        ? profile("100")
        : ok({
            history: [{ id: "101", messagesAdded: [{ message: ref("m1") }] }],
            historyId: "110",
          }),
    { accounts: [connectedAs(1)] }
  );
  const owners = await run(
    Effect.gen(function* lookingTwice() {
      yield* call(receivedEvents.spec, {});
      yield* call(receivedEvents.spec, {});
      return yield* receivedEvents.kept.owners;
    })
  );
  assert.equal(raised.length, 1, "the second look read the history");
  assert.deepEqual(
    owners.map(({ account_id }) => account_id),
    [connectedAs(1).account_id]
  );
});

test("every connected mailbox is followed, or only those the settings name", async () => {
  const accounts = [
    account("work"),
    account("home"),
    account("files", ["google-drive"]),
  ];
  const asked = async (eventAccounts: readonly string[]) => {
    const { run, sent } = mailbox(() => profile("100"), {
      accounts: [...accounts],
      eventAccounts,
    });
    await run(call(receivedEvents.spec, {}));
    return sent.map((each) => each.account);
  };
  assert.deepEqual(await asked([]), ["work", "home"]);
  assert.deepEqual(await asked(["home"]), ["home"]);
});

test("Gmail's limit fails the poll with the wait it asked for, and no address is logged", async () => {
  const { events, run } = mailbox(({ path }) =>
    path === `${ME}/profile`
      ? profile("100")
      : { ...refused(429, "slow down"), headers: { "retry-after": "120" } }
  );
  const failure = await run(
    call(receivedEvents.spec, {}).pipe(
      Effect.andThen(Effect.flip(call(receivedEvents.spec, {})))
    )
  );
  assert.ok(failure._tag === "PollFailed");
  assert.equal(failure.retry_after_ms, 120_000);
  assert.ok(!eventText(events).includes("example.com"));
});
