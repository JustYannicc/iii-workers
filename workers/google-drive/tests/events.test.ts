// Changed files, from the poll to the event, against a stand-in for connect and Drive's change
// log: where a first look starts, which kind each entry is, what each event carries, and what
// happens when Drive refuses. The loop around it is changes()'s own, tested there.
import assert from "node:assert/strict";

import { getAccount, listAccounts, request } from "connect/contracts";
import type { Account } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  eventText,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { FileChanged, fileChanged } from "../src/contracts.ts";
import { fileEvents } from "../src/events.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const START = "/drive/v3/changes/startPageToken";
const CHANGES = "/drive/v3/changes";
const DOC = "application/vnd.google-apps.document";
/** Google's time at the first look, as its Date header says it. */
const BEGAN = "Thu, 24 Dec 2026 08:00:00 GMT";
const OLD = "2026-01-01T00:00:00.000Z";
/** A time so many seconds after the watch began. */
const after = (seconds: number) =>
  new Date(Date.parse(BEGAN) + seconds * 1000).toISOString();

const account = (name: string, services = ["google-drive"]): Account => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: name === "work",
  identity: { id: name, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: "google",
  services,
  sign_in_url: `https://engine.example.com/connect/start?service=google-drive&account=${name}`,
  status: "connected",
});

const ok = (body: Answer["body"]): Answer => ({ body, status: 200 });
const refused = (
  status: number,
  headers: Readonly<Record<string, string>> = {}
): Answer => ({
  body: { error: { code: status, message: "no" } },
  headers,
  status,
});

/** An entry of the log: a Google Doc from before the watch, unless its fields say otherwise. */
const entry = (
  fileId: string,
  seconds: number,
  file: Readonly<Record<string, Schema.Json>> = {}
) => ({
  changeType: "file",
  file: { createdTime: OLD, mimeType: DOC, trashed: false, ...file },
  fileId,
  removed: false,
  time: after(seconds),
});
const gone = (fileId: string, seconds: number) => ({
  changeType: "file",
  fileId,
  removed: true,
  time: after(seconds),
});

type Drive = (sent: Sent & { readonly account: string }) => Answer;

/** Drive's log as pages by token: t0 is where a first look starts. */
const pages =
  (...each: readonly (readonly unknown[])[]): Drive =>
  ({ path, query }) => {
    if (path === START) {
      return { ...ok({ startPageToken: "t0" }), headers: { date: BEGAN } };
    }
    const at = Number(query?.pageToken?.slice(1));
    return ok({
      changes: each[at] ?? [],
      newStartPageToken: `t${Math.min(at + 1, each.length)}`,
    });
  };

const watch = (
  drive: Drive,
  options: {
    readonly accounts?: Account[];
    readonly eventAccounts?: readonly string[];
  } = {}
) => {
  const accounts = options.accounts ?? [account("work")];
  const sent: Sent[] = [];
  const raised: FileChanged[] = [];
  const events: WideEvent[] = [];
  const passed = new Set(service.service.api.pass_headers);
  const connect = serve(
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
        const answer = drive({ ...input, account: named });
        return {
          account: named,
          ...answer,
          // Connect passes only its own headers and those the description names.
          headers: Object.fromEntries(
            Object.entries(answer.headers ?? {}).filter(
              ([name]) => name === "retry-after" || passed.has(name)
            )
          ),
        };
      })
    )
  );
  const layer = fileEvents.layer.pipe(
    Layer.provide(
      settings.of({
        dueLimit: 1000,
        eventAccounts: options.eventAccounts ?? [],
        eventAttempts: 5,
        maxChars: 100_000,
        pollSeconds: 60,
      })
    ),
    Layer.provideMerge(connect),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) =>
          made.functionId === fileChanged.id
            ? Effect.tap(proceed, () =>
                Effect.sync(() => {
                  raised.push(
                    Schema.decodeUnknownSync(FileChanged)(made.payload)
                  );
                })
              )
            : proceed,
        observed: () => true,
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
    /** So many looks, one after another. */
    looks: async (count: number) =>
      await Effect.runPromise(
        Effect.all(
          Array.from({ length: count }, () => call(fileEvents.spec, {}))
        ).pipe(Effect.provide(layer))
      ),
    raised,
    run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
      await Effect.runPromise(effect.pipe(Effect.provide(layer))),
    sent,
  };
};
const kinds = (raised: readonly FileChanged[]) =>
  raised.map(({ file_id, kind }) => `${file_id} ${kind}`);

test("the first look starts from now, then each entry of the log is one event with no name in it", async () => {
  const { looks, raised, sent } = watch(
    pages([
      entry("made", 10, {
        createdTime: after(9),
        lastModifyingUser: { me: true },
        modifiedTime: after(9),
      }),
      entry("given", 20, {
        driveId: "team",
        lastModifyingUser: { me: false },
        sharedWithMeTime: after(19),
      }),
      gone("lost", 30),
    ])
  );
  const [first, second] = await looks(2);
  assert.equal(first?.emitted, 0);
  assert.equal(second?.emitted, 3);
  assert.deepEqual(raised, [
    {
      account: "work",
      at: after(10),
      event_id: `work/made/${after(10)}`,
      file_id: "made",
      kind: "created",
      mime_type: DOC,
      modified_at: after(9),
      modified_by_me: true,
    },
    {
      account: "work",
      at: after(20),
      drive_id: "team",
      event_id: `work/given/${after(20)}`,
      file_id: "given",
      kind: "shared",
      mime_type: DOC,
      modified_by_me: false,
    },
    {
      account: "work",
      at: after(30),
      event_id: `work/lost/${after(30)}`,
      file_id: "lost",
      kind: "removed",
    },
  ]);
  assert.deepEqual(
    sent.map(({ path, query }) => ({ path, query })),
    [
      {
        path: START,
        query: { fields: "startPageToken", supportsAllDrives: "true" },
      },
      {
        path: CHANGES,
        query: {
          // No name, link, owner or address is asked for.
          fields:
            "nextPageToken,newStartPageToken,changes(changeType,time,removed,fileId,file(createdTime,driveId,lastModifyingUser(me),mimeType,modifiedTime,sharedWithMeTime,trashed))",
          includeCorpusRemovals: "true",
          includeItemsFromAllDrives: "true",
          includeRemoved: "true",
          pageSize: "25",
          pageToken: "t0",
          supportsAllDrives: "true",
        },
      },
    ]
  );
});

test("a file is new once: what comes after is changed, trashed and brought back", async () => {
  const made = { createdTime: after(9) };
  const { looks, raised } = watch(
    pages(
      [entry("a", 10, made)],
      [entry("a", 20, made)],
      [entry("a", 30, { ...made, trashed: true })],
      [entry("a", 40, made)],
      [entry("a", 50, made)],
      [gone("a", 60)]
    )
  );
  await looks(7);
  assert.deepEqual(kinds(raised), [
    "a created",
    "a changed",
    "a trashed",
    "a restored",
    "a changed",
    "a removed",
  ]);
  assert.equal(new Set(raised.map(({ event_id }) => event_id)).size, 6);
});

test("a file made and trashed between two looks is not new when it comes back", async () => {
  const made = { createdTime: after(9) };
  const { looks, raised } = watch(
    pages(
      [entry("a", 10, { ...made, trashed: true })],
      [entry("a", 20, made)],
      [entry("a", 30, made)]
    )
  );
  await looks(4);
  assert.deepEqual(kinds(raised), ["a trashed", "a restored", "a changed"]);
});

test("files made in one moment are each new, also when an earlier look read past that time", async () => {
  const { looks, raised } = watch(
    pages(
      [entry("a", 10, { createdTime: after(9) }), entry("old", 12)],
      // Made at the same moment as the first, and in the log only after a later change.
      [
        entry("b", 13, { createdTime: after(9) }),
        entry("a", 13, { createdTime: after(9) }),
      ]
    )
  );
  await looks(3);
  assert.deepEqual(kinds(raised), [
    "a created",
    "old changed",
    "b created",
    "a changed",
  ]);
});

test("a file shared again after access was lost is shared again", async () => {
  const { looks, raised } = watch(
    pages(
      [entry("a", 10, { sharedWithMeTime: after(9) })],
      [gone("a", 20)],
      [entry("a", 30, { sharedWithMeTime: after(29) })],
      [entry("a", 40, { sharedWithMeTime: after(29) })]
    )
  );
  await looks(5);
  assert.deepEqual(kinds(raised), [
    "a shared",
    "a removed",
    "a shared",
    "a changed",
  ]);
});

test("what cannot be told is changed: an old date on a new file, a made-up one, a restore from before", async () => {
  const { looks, raised } = watch(
    pages([
      entry("uploaded-with-its-old-date", 10),
      entry("dated-in-the-future", 11, { createdTime: after(1_000_000) }),
      entry("trashed-before-the-watch", 12),
      // It left the account's log for another drive's, and can still be opened: not removed.
      { ...entry("moved", 13, { driveId: "team" }), removed: true },
    ])
  );
  await looks(2);
  assert.deepEqual(
    new Set(raised.map(({ kind }) => kind)),
    new Set(["changed"])
  );
  assert.equal(raised.length, 4);
  assert.equal(raised[3]?.drive_id, "team");
});

test("more new files than are remembered are never told as new twice", async () => {
  const many = Array.from({ length: 250 }, (_, n) => ({
    createdTime: after(n + 1),
    id: `f${n}`,
  }));
  const pageOf = (from: number, later: number) =>
    many
      .slice(from, from + 25)
      .map(({ createdTime, id }, n) =>
        entry(id, from + n + 1 + later, { createdTime })
      );
  const starts = Array.from({ length: 10 }, (_, n) => n * 25);
  const { looks, raised } = watch(
    pages(
      ...starts.map((from) => pageOf(from, 0)),
      ...starts.map((from) => pageOf(from, 1000))
    )
  );
  await looks(21);
  const told = raised.map(({ kind }) => kind);
  assert.deepEqual(new Set(told.slice(0, 250)), new Set(["created"]));
  assert.deepEqual(new Set(told.slice(250)), new Set(["changed"]));
  assert.equal(told.length, 500);
});

test("a long log is read page after page, and goes on from the last page's token", async () => {
  const byToken = new Map([
    ["t0", { changes: [entry("a", 10)], nextPageToken: "p1" }],
    ["p1", { nextPageToken: "p2" }],
    ["p2", { changes: [entry("b", 20)], newStartPageToken: "t9" }],
    ["t9", { changes: [], newStartPageToken: "t9" }],
  ]);
  const start = pages();
  const { looks, raised, sent } = watch((given) =>
    given.path === START
      ? start(given)
      : ok(byToken.get(given.query?.pageToken ?? ""))
  );
  const answers = await looks(6);
  assert.deepEqual(
    answers.map(({ emitted, more }) => ({ emitted, more })),
    [
      { emitted: 0, more: false },
      { emitted: 1, more: true },
      { emitted: 0, more: true },
      { emitted: 1, more: false },
      { emitted: 0, more: false },
      { emitted: 0, more: false },
    ]
  );
  assert.deepEqual(kinds(raised), ["a changed", "b changed"]);
  // One request a look.
  assert.equal(sent.length, 6);
});

test("a page that does not say where to go on fails instead of repeating itself", async () => {
  const start = pages();
  const { raised, run } = watch((given) =>
    given.path === START ? start(given) : ok({ changes: [entry("a", 10)] })
  );
  const failure = await run(
    call(fileEvents.spec, {}).pipe(
      Effect.andThen(Effect.flip(call(fileEvents.spec, {})))
    )
  );
  assert.equal(failure._tag, "PollFailed");
  assert.deepEqual(raised, []);
});

test("an odd entry is named and holds no other back, an odd field is left out, a shared drive is no file", async () => {
  const { looks, raised } = watch(
    pages([
      { ...entry("timeless", 1), time: "soon" },
      { file: 5, fileId: 7 },
      "nothing",
      { changeType: "drive", driveId: "team", removed: false, time: after(2) },
      entry("odd", 3, {
        createdTime: 12,
        lastModifyingUser: "someone",
        mimeType: null,
        trashed: "no",
      }),
      { ...entry("bare", 4), file: "text" },
      entry("good", 5),
    ])
  );
  const [, second] = await looks(2);
  assert.deepEqual(kinds(raised), [
    "odd changed",
    "bare changed",
    "good changed",
  ]);
  assert.deepEqual(raised[0], {
    account: "work",
    at: after(3),
    event_id: `work/odd/${after(3)}`,
    file_id: "odd",
    kind: "changed",
  });
  assert.ok(second?.looks?.[0]?.codes?.includes("unreadable") === true);
});

/** What the look after a refusal says, when Drive refuses the first token and takes the next. */
const restarted = async (status: number) => {
  let starts = 0;
  const { looks, raised } = watch(({ path, query }) => {
    if (path === START) {
      starts += 1;
      return ok({ startPageToken: `s${starts}` });
    }
    return query?.pageToken === "s1"
      ? refused(status)
      : ok({ changes: [entry("a", 10)], newStartPageToken: "s3" });
  });
  const [, second] = await looks(3);
  // What the new token gives is not lost to the read that tried it.
  assert.deepEqual(kinds(raised), ["a changed"]);
  return second?.looks?.[0]?.restarted;
};

test("a page token Drive no longer takes starts again from now, and says so", async () => {
  assert.equal(await restarted(400), "token_dropped");
  assert.equal(await restarted(404), "token_dropped");
  assert.equal(await restarted(410), "token_dropped");
});

test("a refusal that is not about the token fails the poll, and what waited comes once it is over", async () => {
  const log = pages([entry("a", 10)]);
  let broken = true;
  const { raised, run } = watch((given) =>
    given.path === START || !broken ? log(given) : refused(400)
  );
  const failure = await run(
    Effect.gen(function* refusedThenNot() {
      yield* call(fileEvents.spec, {});
      const refusal = yield* Effect.flip(call(fileEvents.spec, {}));
      broken = false;
      yield* call(fileEvents.spec, {});
      return refusal;
    })
  );
  assert.equal(failure._tag, "PollFailed");
  assert.deepEqual(kinds(raised), ["a changed"]);
});

test("a file with a date in the future is not new once that time has come", async () => {
  const ahead = { createdTime: after(7200) };
  const { looks, raised } = watch(
    pages(
      [entry("a", 10, ahead)],
      [entry("a", 7100, ahead)],
      [entry("a", 7300, ahead)]
    )
  );
  await looks(4);
  assert.deepEqual(kinds(raised), ["a changed", "a changed", "a changed"]);
});

test("a shared file whose time of sharing goes away is not new again", async () => {
  const made = { createdTime: after(5) };
  const { looks, raised } = watch(
    pages(
      [entry("a", 10, { ...made, sharedWithMeTime: after(9) })],
      [entry("a", 20, made)]
    )
  );
  await looks(3);
  assert.deepEqual(kinds(raised), ["a shared", "a changed"]);
});

test("a file that says nothing of the trash is not in it", async () => {
  const { trashed: _unsaid, ...file } = entry("a", 20).file;
  const { looks, raised } = watch(
    pages([entry("a", 10, { trashed: true })], [{ ...entry("a", 20), file }])
  );
  await looks(3);
  assert.deepEqual(kinds(raised), ["a trashed", "a restored"]);
});

test("a trashed file the log says nothing of is not brought back", async () => {
  const { looks, raised } = watch(
    pages(
      [entry("a", 10, { trashed: true })],
      [{ ...entry("a", 20), file: "text" }],
      [entry("a", 30)]
    )
  );
  await looks(4);
  assert.deepEqual(kinds(raised), ["a trashed", "a changed", "a restored"]);
});

test("new files that come late in a burst of more than are remembered are still reported", async () => {
  // The first 20 of 300 changed again before they were read, so the log has them last.
  const many = Array.from({ length: 300 }, (_, n) => ({
    createdTime: after(n + 1),
    id: `f${n}`,
  }));
  const log = [...many.slice(20), ...many.slice(0, 20)].map(
    ({ createdTime, id }, n) => entry(id, 400 + n, { createdTime })
  );
  const { looks, raised } = watch(
    pages(
      ...Array.from({ length: 12 }, (_, n) => log.slice(n * 25, n * 25 + 25))
    )
  );
  await looks(13);
  assert.equal(new Set(raised.map(({ file_id }) => file_id)).size, 300);
  assert.deepEqual(
    new Set(raised.slice(0, 280).map(({ kind }) => kind)),
    new Set(["created"])
  );
  assert.deepEqual(
    new Set(raised.slice(280).map(({ kind }) => kind)),
    new Set(["changed"])
  );
});

test("an account name given to somebody else starts from now instead of reading their past", async () => {
  const { accounts, raised, run, sent } = watch(pages([entry("theirs", 10)]));
  const second = await run(
    Effect.gen(function* renamed() {
      yield* call(fileEvents.spec, {});
      accounts[0] = {
        ...account("work"),
        identity: { id: "someone-else", name: "other@example.com" },
      };
      return yield* call(fileEvents.spec, {});
    })
  );
  assert.equal(second.looks?.[0]?.restarted, "account_changed");
  assert.deepEqual(raised, []);
  assert.deepEqual(
    sent.map(({ path }) => path),
    [START, START]
  );
});

test("every connected Drive is followed, or only those the settings name", async () => {
  const accounts = [
    account("work"),
    account("home"),
    account("mail", ["gmail"]),
  ];
  const asked = async (eventAccounts: readonly string[]) => {
    const { looks, sent } = watch(pages(), {
      accounts: [...accounts],
      eventAccounts,
    });
    await looks(1);
    return sent.map((each) => each.account);
  };
  assert.deepEqual(await asked([]), ["work", "home"]);
  assert.deepEqual(await asked(["home"]), ["home"]);
});

test("without Google's time nothing is called new until an answer has it", async () => {
  const start = pages();
  const { looks, raised } = watch((given) => {
    if (given.path === START) {
      return ok({ startPageToken: "t0" });
    }
    const page = given.query?.pageToken === "t0" ? "a" : "b";
    return given.query?.pageToken === "t2"
      ? start(given)
      : {
          ...ok({
            changes: [entry(page, 20, { createdTime: after(15) })],
            newStartPageToken: page === "a" ? "t1" : "t2",
          }),
          headers: { date: BEGAN },
        };
  });
  await looks(3);
  assert.deepEqual(kinds(raised), ["a changed", "b created"]);
});

test("Drive's limit fails the poll with the wait it asked for, and no word of a person is logged", async () => {
  const start = pages();
  const { events, run } = watch((given) =>
    given.path === START ? start(given) : refused(429, { "retry-after": "120" })
  );
  const failure = await run(
    call(fileEvents.spec, {}).pipe(
      Effect.andThen(Effect.flip(call(fileEvents.spec, {})))
    )
  );
  assert.ok(failure._tag === "PollFailed");
  assert.equal(failure.retry_after_ms, 120_000);
  assert.ok(!eventText(events).includes("example.com"));
});

test("a name Drive sends unasked reaches neither the event nor the logs", async () => {
  const { events, looks, raised } = watch(
    pages([
      entry("a", 10, {
        lastModifyingUser: { displayName: "Ada Private", me: false },
        name: "Private plan",
        owners: [{ emailAddress: "ada@example.com" }],
        webViewLink: "https://docs.example.com/private",
      }),
    ])
  );
  await looks(2);
  assert.equal(raised.length, 1);
  const said = `${JSON.stringify(raised)}${eventText(events)}`;
  assert.ok(!/private|ada|example\.com/iu.test(said));
});
