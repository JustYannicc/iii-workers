// A scheduled send through Google's own tools: whatever leaves open whether the mail went out, it is
// sent no second time, and the row says so.
import "iii-effect/private";
import assert from "node:assert/strict";

import { request } from "connect/contracts";
import { toolReply, toolStandIn } from "connect/testing";
import type { ToolReply } from "connect/testing";
import { Route } from "connect/tools";
import { Effect, Layer, ManagedRuntime, Result, Schema } from "effect";
import { gmailTools as published, googleRefusal } from "google-suite/testing";
import {
  call,
  CallFailed,
  implement,
  memoryState,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { withJournalScopes } from "iii-effect-workflow/testing";
import { stateList, stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { createScheduled, listScheduled, sendDraft } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { Scheduled } from "../src/scheduled-contracts.ts";
import { settings } from "../src/settings.ts";
import { gmailTools as tools } from "../src/tools.ts";
import { workflowLayer } from "../src/workflows.ts";

const SENT = { id: "m9", labelIds: ["SENT"], threadId: "t9" };

/** What a row and the service know once a send planned for soon has ended. */
const planned = async (
  replies: ToolReply | readonly [ToolReply, ...ToolReply[]],
  {
    intercept,
    triedBefore = 0,
  }: {
    readonly intercept?: TestLayerOptions["intercept"];
    readonly triedBefore?: number;
  } = {}
) => {
  const [first, ...rest] = [replies].flat();
  assert.ok(first !== undefined);
  const { door, sent } = toolStandIn({
    answer: (_, nth) => (nth === 1 ? first : (rest[nth - 2] ?? first)),
    published,
    tools,
  });
  const state = memoryState();
  const draft = { id: "r1", message: { id: "m9", threadId: "t9" } };
  // Whether the draft is there is asked over the API when the send is planned.
  const api = serve(
    implement(request, () =>
      Effect.succeed({ account: "work", body: draft, status: 200 })
    )
  );
  const worker = functions.pipe(
    Layer.provide(
      settings.of({
        maxAttachmentMegabytes: 10,
        maxBodyChars: 20_000,
        maxMessageMegabytes: 25,
        searchLimit: 20,
      })
    ),
    Layer.provide(workflowLayer({ sweep: false, worker: "gmail" })),
    Layer.provide(Layer.succeed(Route, "tools"))
  );
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(worker, api, door).pipe(
      Layer.provideMerge(
        testLayer(
          intercept === undefined
            ? { state: withJournalScopes(state) }
            : { intercept, state: withJournalScopes(state) }
        )
      )
    )
  );
  onTestFinished(async () => {
    await runtime.dispose();
  });
  const created = await runtime.runPromise(
    call(createScheduled, {
      account: "work",
      draft_id: "r1",
      send_at: new Date(Date.now() + 300).toISOString(),
    })
  );
  if (triedBefore > 0) {
    // As a worker that stopped in the middle of the send left it.
    const scope = "gmail.scheduled";
    const [row] = Schema.decodeUnknownSync(Schema.Array(Scheduled))(
      state(stateList.id, { scope })?.value
    );
    state(stateSet.id, {
      key: created.id,
      scope,
      value: { ...row, send_attempts: triedBefore },
    });
  }
  const rowNow = Effect.result(call(listScheduled, { all: true })).pipe(
    Effect.map((listed) =>
      Result.isSuccess(listed)
        ? listed.success.scheduled.find(({ id }) => id === created.id)
        : undefined
    )
  );
  let row = await runtime.runPromise(rowNow);
  await Effect.runPromise(
    waitFor(
      "the send to end",
      Effect.promise(async () => {
        row = await runtime.runPromise(rowNow);
        return row?.status !== "waiting" && row?.status !== "sending";
      })
    )
  );
  return { failure: row?.failure, sent: sent.length, status: row?.status };
};

const MAYBE = { failure: "MayHaveBeenSent", sent: 1, status: "failed" };

test("a mail that went out is sent", async () => {
  assert.deepEqual(await planned(toolReply.answers(SENT)), {
    failure: undefined,
    sent: 1,
    status: "sent",
  });
});

test.each([
  { reply: toolReply.result({ content: [] }), what: "no data" },
  { reply: toolReply.answers({ id: "m9" }), what: "half its data" },
  {
    reply: toolReply.answers({ ...SENT, snippet: "x".repeat(11_000_000) }),
    what: "more than connect hands on",
  },
  { reply: toolReply.breaks, what: "no whole answer" },
  { reply: toolReply.http(429), what: "a 429" },
])(
  "an answer with $what: sent once, and the row says that it may have been",
  async ({ reply }) => {
    assert.deepEqual(await planned(reply), MAYBE);
  }
);

test("a send a stopped worker had begun is not made again", async () => {
  assert.deepEqual(await planned(toolReply.answers(SENT), { triedBefore: 1 }), {
    ...MAYBE,
    sent: 0,
  });
});

test("a refusal that says nothing was done keeps its name", async () => {
  assert.deepEqual(await planned(googleRefusal(403, "PERMISSION_DENIED")), {
    failure: "ServiceRefused",
    sent: 1,
    status: "failed",
  });
});

test("a draft deleted after a try that sent nothing is gone, not sent", async () => {
  assert.deepEqual(
    await planned([toolReply.unreachable, googleRefusal(404, "NOT_FOUND")]),
    { failure: undefined, sent: 2, status: "gone" }
  );
});

test("a send whose own answer was lost on the way to the schedule is not made again", async () => {
  const lost = new CallFailed({
    code: "TIMEOUT",
    functionId: sendDraft.id,
    message: "no answer in time",
  });
  assert.deepEqual(
    await planned(toolReply.answers(SENT), {
      intercept: ({ functionId }, invoke) =>
        functionId === sendDraft.id
          ? invoke.pipe(Effect.andThen(Effect.fail(lost)))
          : invoke,
    }),
    MAYBE
  );
});
