// The two functions that can go through Google's own tools: what they send, held to the schemas
// Google publishes, that they answer as through the API, that asking in the middle does nothing
// twice, and that a refusal never leads to the API.
import "iii-effect/private";
import assert from "node:assert/strict";

import { listAccounts, request } from "connect/contracts";
import { askedAtEveryStep, toolReply, toolStandIn } from "connect/testing";
import type { ToolReply, ToolSent } from "connect/testing";
import { Route } from "connect/tools";
import { Effect, Layer, Result, Schema } from "effect";
import {
  gmailTools as published,
  googleBlocked,
  googleDeclined,
  googleRefusal,
} from "google-suite/testing/tools";
import { call, implement, memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { withJournalScopes } from "iii-effect-workflow/testing";
import { test } from "vitest";

import { searchMessages, sendDraft } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import { gmailTools as tools } from "../src/tools.ts";
import { workflowLayer } from "../src/workflows.ts";
import { account } from "./harness.ts";

const defaults = {
  maxAttachmentMegabytes: 10,
  maxBodyChars: 20_000,
  maxMessageMegabytes: 25,
  searchLimit: 20,
};

/** The worker with its switch on, or as it is, and every request it made to the API. */
const worldOf =
  (toApi: string[] | "door", names: readonly string[] = [], route?: "tools") =>
  (door: Layer.Layer<never, never, IIIWorker>) => {
    const accounts = serve(
      implement(listAccounts, () =>
        Effect.succeed({ accounts: names.map((name) => account(name)) })
      )
    );
    // At every step the door has connect's ways to the API, and sees whoever uses them.
    const connect =
      toApi === "door"
        ? accounts
        : Layer.mergeAll(
            accounts,
            serve(
              implement(request, ({ method, path }) =>
                Effect.sync(() => {
                  toApi.push(`${method} ${path}`);
                  return {
                    account: "work",
                    body: { id: "m1", threadId: "t1" },
                    status: 200,
                  };
                })
              )
            )
          );
    const worker = functions.pipe(
      Layer.provide(settings.of(defaults)),
      Layer.provide(workflowLayer({ sweep: false, worker: "gmail" })),
      Layer.provide(Layer.succeed(Route, route ?? "api"))
    );
    const layer = Layer.mergeAll(worker, connect, door).pipe(
      Layer.provideMerge(testLayer({ state: withJournalScopes(memoryState()) }))
    );
    return {
      run: async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
        await Effect.runPromise(
          Effect.result(effect).pipe(Effect.provide(layer))
        ),
    };
  };

const message = (id: string, minutes: number, more = {}) => ({
  addressDisplayNames: [
    { displayName: "Ada Lovelace", emailAddress: "ada@example.com" },
    { displayName: "Lee, Sam", emailAddress: "sam@example.com" },
  ],
  date: `2026-12-24T09:${minutes}:00Z`,
  id,
  internalDate: String(Date.parse(`2026-12-24T09:${minutes}:30Z`)),
  labelIds: ["INBOX", "UNREAD"],
  sender: "ada@example.com",
  snippet: "Shall we",
  subject: "Lunch",
  toRecipients: ["sam@example.com", "plain@example.com"],
  ...more,
});

const SENT = { id: "m9", labelIds: ["SENT"], threadId: "t9" };

const answer = ({ arguments: { pageToken }, tool }: ToolSent): ToolReply => {
  if (tool === "send_message") {
    return toolReply.answers(SENT);
  }
  return pageToken === undefined
    ? toolReply.answers({
        nextPageToken: "more",
        threads: [
          { id: "t1", messages: [message("m1", 10), message("m2", 30)] },
        ],
      })
    : toolReply.answers({
        threads: [{ id: "t2", messages: [message("m3", 20)] }],
      });
};

const byTools = (given = answer, names: readonly string[] = []) => {
  const toApi: string[] = [];
  const stand = toolStandIn({
    answer: given,
    published,
    tools,
  });
  return { ...stand, ...worldOf(toApi, names, "tools")(stand.door), toApi };
};

test("both functions go to the API and call no tool, as shipped", async () => {
  const toApi: string[] = [];
  const { door, sent } = toolStandIn({
    answer,
    published,
    tools,
  });
  const { run } = worldOf(toApi)(door);
  await run(call(searchMessages, { account: "work", query: "lunch" }));
  await run(call(sendDraft, { account: "work", id: "r1" }));
  assert.deepEqual(toApi, [
    "GET /gmail/v1/users/me/messages",
    "POST /gmail/v1/users/me/drafts/send",
  ]);
  assert.deepEqual(sent, []);
});

test("a search answers the messages as through the API, newest first and no more than asked", async () => {
  const { faults, run, sent, toApi } = byTools();
  const result = await run(
    call(searchMessages, { account: "work", limit: 3, query: "from:ada" })
  );
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(
    result.success.messages.map(({ id }) => id),
    ["m2", "m3", "m1"]
  );
  assert.deepEqual(result.success.messages[0], {
    account: "work",
    date: "2026-12-24T09:30:00Z",
    from: "Ada Lovelace <ada@example.com>",
    id: "m2",
    label_ids: ["INBOX", "UNREAD"],
    received_at: "2026-12-24T09:30:30.000Z",
    snippet: "Shall we",
    subject: "Lunch",
    thread_id: "t1",
    to: '"Lee, Sam" <sam@example.com>, plain@example.com',
  });
  const view = "THREAD_VIEW_MINIMAL";
  assert.deepEqual(
    sent.map(({ arguments: given }) => given),
    [
      { pageSize: 3, query: "from:ada", view },
      { pageSize: 1, pageToken: "more", query: "from:ada", view },
    ]
  );
  assert.deepEqual([...faults, ...toApi], []);
});

test("nothing found is an empty answer, and empty pages are followed only so far", async () => {
  const none = byTools(() => toolReply.answers({}));
  const result = await none.run(
    call(searchMessages, { account: "work", query: "x" })
  );
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(result.success.messages, []);
  const endless = byTools(() => toolReply.answers({ nextPageToken: "more" }));
  await endless.run(call(searchMessages, { account: "work", query: "x" }));
  assert.equal(endless.sent.length, 4);
});

test("a search of every account asks each, and names the one an administrator blocks", async () => {
  const { run, toApi } = byTools(
    (sent) => (sent.account === "work" ? googleBlocked : answer(sent)),
    ["personal", "work"]
  );
  const result = await run(call(searchMessages, { limit: 1, query: "x" }));
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(
    result.success.messages.map((each) => each.account),
    ["personal"]
  );
  assert.deepEqual(
    result.success.missed.map((each) => each.account),
    ["work"]
  );
  assert.match(result.success.missed[0]?.reason ?? "", /administrator/iu);
  assert.deepEqual(toApi, []);
});

test("a draft is sent as it is, once, and answers as through the API", async () => {
  const { faults, run, sent, toApi } = byTools();
  const result = await run(call(sendDraft, { account: "work", id: "r1" }));
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(result.success, {
    id: "m9",
    label_ids: ["SENT"],
    thread_id: "t9",
  });
  assert.deepEqual(sent, [
    { account: "work", arguments: { draftId: "r1" }, tool: "send_message" },
  ]);
  assert.deepEqual([...faults, ...toApi], []);
});

test("each function may be asked at every step without doing anything twice", async () => {
  const options = {
    answer,
    published,
    tools,
    world: worldOf("door", ["personal", "work"], "tools"),
  };
  assert.equal(
    await askedAtEveryStep(
      searchMessages,
      { account: "work", limit: 3, query: "x" },
      options
    ),
    2
  );
  // Of every account, two of them with two pages each.
  assert.equal(
    await askedAtEveryStep(searchMessages, { limit: 3, query: "x" }, options),
    4
  );
  assert.equal(
    await askedAtEveryStep(sendDraft, { account: "work", id: "r1" }, options),
    1
  );
});

const REFUSALS: readonly (readonly [ToolReply, string, boolean])[] = [
  [toolReply.asks, "ToolRefused", false],
  [googleDeclined, "ToolRefused", false],
  [googleBlocked, "ToolRefused", false],
  [
    toolReply.fails(
      "Action canceled. The user declined the confirmation request."
    ),
    "ToolRefused",
    false,
  ],
  [googleRefusal(429, "RESOURCE_EXHAUSTED"), "ToolRefused", true],
  [toolReply.http(429), "ToolRefused", true],
  [googleRefusal(404, "NOT_FOUND"), "DraftNotFound", false],
  [googleRefusal(403, "PERMISSION_DENIED"), "ServiceRefused", false],
  [toolReply.fails("Something else."), "ServiceRefused", true],
  [toolReply.http(401), "SignInRequired", false],
  [toolReply.breaks, "ServiceUnavailable", true],
  [toolReply.result({ content: [] }), "ServiceUnavailable", true],
  [toolReply.answers({ id: "m9" }), "ServiceUnavailable", true],
];

const Said = Schema.Struct({
  _tag: Schema.String,
  may_have_run: Schema.optional(Schema.Boolean),
});

const decodeSaid = Schema.decodeUnknownSync(Schema.fromJsonString(Said));

const sendTo = async (reply: ToolReply) => {
  const { run, sent, toApi } = byTools(() => reply);
  const result = await run(call(sendDraft, { account: "work", id: "r1" }));
  assert.ok(Result.isFailure(result));
  const said = decodeSaid(JSON.stringify(result.failure));
  return [said._tag, said.may_have_run ?? false, sent.length, toApi];
};

test("whatever refuses a send, it is the function's failure and the API is not asked", async () => {
  assert.deepEqual(
    await Promise.all(REFUSALS.map(async ([reply]) => await sendTo(reply))),
    REFUSALS.map(([, tag, maybe]) => [tag, maybe, 1, []])
  );
});
