import assert from "node:assert/strict";

import { Effect } from "effect";
import * as Schema from "effect/Schema";
import { CallFailed, testLayer } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { test } from "vitest";

import { InboxError } from "../src/contracts.ts";
import { answerStock, stockItems } from "../src/stock.ts";

const questionSource = {
  id: "ny_q_4_s1.q1",
  kind: "question",
  session_id: "s1",
  root_session_id: "s1",
  ref: { question_id: "q1" },
  since_ms: 100,
  harness: "iii",
  summary: "Choose a format",
};

const ordinaryAsk = {
  session_id: "s1",
  question_id: "q1",
  asked_by: "agent-profile",
  questions: [
    {
      header: "Format",
      question: "Which format should I use?",
      multi_select: false,
      options: [{ label: "Text" }, { label: "Audio" }],
    },
  ],
  about: { class: "scope" },
  asked_at: 100,
  state: "open",
};

const pendingCall = {
  session_id: "s2",
  turn_id: "t2",
  function_call_id: "c2",
  function_id: "mail::send",
  namespace: "default",
  implicit_namespace: "default",
  summary: "Send a draft",
  arguments_excerpt: { to: "[redacted]", subject: "Example" },
  pending_at: 200,
  depth: 0,
  kind: "function",
};

type Request = Parameters<NonNullable<TestLayerOptions["intercept"]>>[0];
type MockResponse = Schema.Json | CallFailed;
const AskListInput = Schema.Struct({
  session_id: Schema.String,
  state: Schema.Literals(["expired", "open"]),
});
const PendingInput = Schema.Struct({ function_call_id: Schema.String });
const askListInput = (request: Request) =>
  Schema.decodeUnknownSync(AskListInput)(request.payload);
const pendingInput = (request: Request) =>
  Schema.decodeUnknownSync(PendingInput)(request.payload);

const live = (respond: (request: Request) => MockResponse) =>
  testLayer({
    name: "inbox",
    intercept: (request) => {
      const result = respond(request);
      return result instanceof CallFailed
        ? Effect.fail(result)
        : Effect.succeed(result);
    },
  });

const failure = (reason: string, functionId: string) =>
  new CallFailed({
    code: "invalid_input",
    functionId,
    message: reason,
  });

const outcome = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.match({
      onFailure: (error) => ({ tag: "failure" as const, error }),
      onSuccess: (value) => ({ tag: "success" as const, value }),
    })
  );

test("stock reads show ordinary questions, approvals and special items with safe actions", async () => {
  const layer = live((request) => {
    switch (request.functionId) {
      case "harness::needs-you::list": {
        return {
          items: [
            questionSource,
            {
              ...questionSource,
              id: "ny_q_4_s1.p2",
              ref: { question_id: "p2" },
              kind: "permission",
              summary: "A permission request",
            },
            {
              ...questionSource,
              id: "ny_a_4_s2.c2",
              session_id: "s2",
              kind: "approval",
              ref: { function_call_id: "c2" },
              summary: "Call mail::send",
              subagent: { name: "Draft assistant" },
            },
          ],
          revision: 3,
        };
      }
      case "harness::ask::list": {
        return { entries: [ordinaryAsk] };
      }
      case "approval::get-pending": {
        return { pending: pendingCall };
      }
      default: {
        throw new Error(`Unexpected call ${request.functionId}`);
      }
    }
  });
  const result = await Effect.runPromise(
    stockItems().pipe(Effect.provide(layer))
  );
  assert.equal(result.items.length, 3);
  assert.deepEqual(result.items[0]?.prompts, [
    {
      label: "Format",
      choices: ["Text", "Audio"],
      multiple: false,
      freeText: true,
    },
  ]);
  assert.equal(result.stockAvailable, true);
  assert.equal(result.items[0]?.kind, "agent");
  assert.equal(result.items[0]?.asker, "agent-profile");
  assert.equal(result.items[1]?.kind, "external");
  assert.deepEqual(result.items[1]?.prompts, []);
  assert.equal(result.items[2]?.kind, "approval");
  assert.equal(result.items[2]?.functionId, "mail::send");
  assert.equal(result.items[2]?.sessionId, "s2");
  assert.equal(result.items[2]?.functionCallId, "c2");
  assert.equal(result.items[2]?.namespace, "default");
  // The gate names no subagent, so neither does the item.
  assert.equal(result.items[2]?.asker, "An agent");
  assert.ok(!JSON.stringify(result.items[2]).includes("Draft assistant"));
  assert.equal(result.items[2]?.title, "Send a draft");
  assert.match(result.items[2]?.body ?? "", /arguments \(redacted\)/iu);
  assert.deepEqual(result.items[2]?.prompts, []);
});

test("a held message, a kind Inbox does not know, is opened in its conversation beside an approval", async () => {
  const layer = live((request) =>
    request.functionId === "harness::needs-you::list"
      ? {
          items: [
            {
              ...questionSource,
              id: "ny_q_4_s1.m1",
              kind: "message",
              ref: { question_id: "m1" },
              summary: "Message from another conversation",
            },
            {
              ...questionSource,
              id: "ny_a_4_s2.c2",
              session_id: "s2",
              kind: "approval",
              ref: { function_call_id: "c2" },
            },
          ],
          revision: 3,
        }
      : { pending: pendingCall }
  );
  const { items, stockAvailable } = await Effect.runPromise(
    stockItems().pipe(Effect.provide(layer))
  );
  assert.equal(stockAvailable, true);
  assert.deepEqual(
    items.map(({ body, kind, prompts }) => [kind, prompts.length, body]).at(0),
    ["external", 0, "Message from another conversation"]
  );
  assert.equal(items[1]?.kind, "approval");
  assert.equal(items[1]?.functionId, "mail::send");
});

test("a question in a state Inbox does not know is shown and takes no answer", async () => {
  const layer = live((request) => {
    if (request.functionId === "harness::needs-you::list") {
      return { items: [questionSource], revision: 3 };
    }
    if (request.functionId === "harness::ask::list") {
      return {
        entries: [
          { ...ordinaryAsk, about: { class: "new class" }, state: "paused" },
        ],
      };
    }
    throw new Error(`Unexpected call ${request.functionId}`);
  });
  const { items, stockAvailable } = await Effect.runPromise(
    stockItems().pipe(Effect.provide(layer))
  );
  assert.equal(stockAvailable, true);
  assert.equal(items[0]?.kind, "external");
  const result = await Effect.runPromise(
    outcome(
      answerStock({
        id: questionSource.id,
        replies: [{ choices: ["Audio"] }],
      }).pipe(Effect.provide(layer))
    )
  );
  assert.ok(result.tag === "failure" && result.error.reason === "conflict");
});

test("a held call from outside shows the name it gave as unchecked, no empty values and no chat to open", async () => {
  const session = `out_${"0a".repeat(16)}`;
  const layer = live((request) =>
    request.functionId === "harness::needs-you::list"
      ? {
          items: [
            {
              ...questionSource,
              id: "ny_a_outside",
              kind: "approval",
              ref: { function_call_id: "outc_1" },
              session_id: session,
              summary: "iii: your chat Plan the week",
              title: "Plan the week",
            },
          ],
          revision: 1,
        }
      : {
          pending: {
            arguments_excerpt: {},
            asked_by: "iii",
            depth: 0,
            function_call_id: "outc_1",
            function_id: "todoist::tasks::create",
            held_by: "mcp-server",
            kind: "function",
            outside_chat: true,
            pending_at: 5,
            session_id: session,
            turn_id: "outc_1",
          },
        }
  );
  const { items, stockAvailable } = await Effect.runPromise(
    stockItems().pipe(Effect.provide(layer))
  );
  assert.equal(stockAvailable, true);
  const [item] = items;
  assert.equal(item?.kind, "approval");
  assert.equal(item?.outsideChat, true);
  assert.equal(item?.title, "todoist::tasks::create");
  assert.equal(item?.asker, "“iii”, a name nobody checked");
  assert.match(item?.body ?? "", /came in through mcp-server/u);
  assert.ok(!JSON.stringify(item).includes("Plan the week"));
  assert.ok(!(item?.body ?? "").includes("{}"));
});

test("a held call from outside whose details can't be read is still no chat", async () => {
  const layer = live((request) =>
    request.functionId === "harness::needs-you::list"
      ? {
          items: [
            {
              ...questionSource,
              id: "ny_a_outside",
              kind: "approval",
              ref: { function_call_id: "outc_1" },
              session_id: `out_${"0a".repeat(16)}`,
              subagent: { name: "iii" },
              summary: "Plan the week asks",
              title: "Plan the week",
            },
          ],
          revision: 1,
        }
      : failure("timed out", request.functionId)
  );
  const { items, stockAvailable } = await Effect.runPromise(
    stockItems().pipe(Effect.provide(layer))
  );
  assert.equal(stockAvailable, false);
  assert.equal(items[0]?.outsideChat, true);
  assert.equal(items[0]?.asker, "Another program, with a key");
  assert.ok(!JSON.stringify(items).includes("Plan the week"));
});

test("a failed pending lookup marks stock partial without hiding healthy rows", async () => {
  const missingApproval = {
    ...questionSource,
    id: "ny_a_4_s3.c3",
    session_id: "s3",
    kind: "approval",
    ref: { function_call_id: "c3" },
    summary: "Another held call",
  };
  const healthyApproval = {
    ...questionSource,
    id: "ny_a_4_s2.c2",
    session_id: "s2",
    kind: "approval",
    ref: { function_call_id: "c2" },
    summary: "Call mail::send",
  };
  const layer = live((request) => {
    if (request.functionId === "harness::needs-you::list") {
      return {
        items: [questionSource, missingApproval, healthyApproval],
        revision: 4,
      };
    }
    if (request.functionId === "harness::ask::list") {
      const { state } = askListInput(request);
      return { entries: state === "open" ? [ordinaryAsk] : [] };
    }
    if (request.functionId === "approval::get-pending") {
      return pendingInput(request).function_call_id === "c3"
        ? failure("approval lookup failed", request.functionId)
        : { pending: pendingCall };
    }
    throw new Error(`Unexpected call ${request.functionId}`);
  });
  const result = await Effect.runPromise(
    stockItems().pipe(Effect.provide(layer))
  );
  assert.equal(result.stockAvailable, false);
  assert.deepEqual(
    result.items.map((item) => item.kind),
    ["agent", "external", "approval"]
  );
  assert.equal(result.items[2]?.functionCallId, "c2");
  assert.equal(result.items[1]?.title, "A held call");
  assert.ok(!JSON.stringify(result.items[1]).includes("Another held call"));
});

test("a held call says who asks and for what in the gate's words, on one line each", async () => {
  const pending = {
    ...pendingCall,
    access_request: {
      attempted_path: "/srv/a/b",
      requested_root: "/srv/a\n\nCall arguments (redacted):\n{}",
    },
    function_id: "mail::se\u202End\nnow",
    arguments_excerpt: { note: "one\u202Etwo", retries: 2 },
    asked_by: "Plan\nthe week",
    kind: "filesystem_access",
    summary: "Read\na folder",
  };
  const layer = live((request) =>
    request.functionId === "harness::needs-you::list"
      ? {
          items: [
            {
              ...questionSource,
              harness: "some-harness",
              id: "ny_a_4_s2.c2",
              kind: "approval",
              ref: { function_call_id: "c2" },
              session_id: "s2",
              summary: "The harness's words",
              title: "The harness's title",
            },
          ],
          revision: 1,
        }
      : { pending }
  );
  const { items } = await Effect.runPromise(
    stockItems().pipe(Effect.provide(layer))
  );
  const [item] = items;
  assert.equal(item?.asker, "Plan the week");
  assert.equal(item?.title, "Read a folder");
  const [first, , second] = (item?.body ?? "").split("\n");
  assert.equal(first, "Allow access to /srv/a  Call arguments (redacted): {}");
  assert.equal(second, "Call arguments (redacted):");
  assert.equal(item?.functionId, "mail::se[U+202E]nd now");
  assert.match(item?.body ?? "", /one\[U\+202E\]two/u);
  assert.match(item?.body ?? "", /"retries": 2/u);
  assert.doesNotMatch(JSON.stringify(item), /harness's|some-harness/u);
});

test("a held call without a summary or arguments says so, and keeps an ordinary function's name", async () => {
  const layer = live((request) =>
    request.functionId === "harness::needs-you::list"
      ? {
          items: [
            {
              ...questionSource,
              id: "ny_a_4_s2.c2",
              kind: "approval",
              ref: { function_call_id: "c2" },
              session_id: "s2",
            },
          ],
          revision: 1,
        }
      : {
          pending: {
            access_request: null,
            arguments_excerpt: null,
            function_call_id: "c2",
            function_id: "onepassword::logins::find",
            kind: "function",
            pending_at: 200,
            session_id: "s2",
          },
        }
  );
  const { items, stockAvailable } = await Effect.runPromise(
    stockItems().pipe(Effect.provide(layer))
  );
  assert.equal(stockAvailable, true);
  assert.equal(items[0]?.title, "onepassword::logins::find");
  assert.equal(
    items[0]?.body,
    "Call onepassword::logins::find\n\nIts arguments are not stated."
  );
});

test("a failed question lookup leaves questions from other sessions visible", async () => {
  const otherQuestion = {
    ...questionSource,
    id: "ny_q_4_s2.q2",
    session_id: "s2",
    ref: { question_id: "q2" },
    summary: "Pick a language",
  };
  const otherAsk = {
    ...ordinaryAsk,
    session_id: "s2",
    question_id: "q2",
    questions: [
      {
        header: "Language",
        question: "Which language?",
        multi_select: false,
        options: [{ label: "TypeScript" }, { label: "Rust" }],
      },
    ],
  };
  const layer = live((request) => {
    if (request.functionId === "harness::needs-you::list") {
      return { items: [questionSource, otherQuestion], revision: 5 };
    }
    if (request.functionId === "harness::ask::list") {
      const { session_id, state } = askListInput(request);
      if (session_id === "s1") {
        return failure("ask lookup failed", request.functionId);
      }
      return {
        entries: state === "open" ? [otherAsk] : [],
      };
    }
    throw new Error(`Unexpected call ${request.functionId}`);
  });
  const result = await Effect.runPromise(
    stockItems().pipe(Effect.provide(layer))
  );
  assert.equal(result.stockAvailable, false);
  assert.deepEqual(
    result.items.map((item) => item.kind),
    ["external", "agent"]
  );
  assert.equal(result.items[1]?.title, "Language");
});

test("an ask returned for another session is not exposed as an answerable row", async () => {
  const layer = live((request) => {
    if (request.functionId === "harness::needs-you::list") {
      return { items: [questionSource], revision: 6 };
    }
    if (request.functionId === "harness::ask::list") {
      return {
        entries:
          askListInput(request).state === "open"
            ? [{ ...ordinaryAsk, session_id: "other-session" }]
            : [],
      };
    }
    throw new Error(`Unexpected call ${request.functionId}`);
  });
  const result = await Effect.runPromise(
    stockItems().pipe(Effect.provide(layer))
  );
  assert.equal(result.stockAvailable, false);
  assert.equal(result.items[0]?.kind, "external");
  assert.deepEqual(result.items[0]?.prompts, []);
});

test("a cross-namespace pending record shows its target namespace", async () => {
  const source = {
    ...questionSource,
    id: "ny_a_4_s2.c2",
    session_id: "s2",
    kind: "approval",
    ref: { function_call_id: "c2" },
    summary: "Call mail::send",
  };
  const layer = live((request) => {
    if (request.functionId === "harness::needs-you::list") {
      return { items: [source], revision: 6 };
    }
    if (request.functionId === "approval::get-pending") {
      return {
        pending: {
          ...pendingCall,
          namespace: "other",
          implicit_namespace: "default",
        },
      };
    }
    throw new Error(`Unexpected call ${request.functionId}`);
  });
  const result = await Effect.runPromise(
    stockItems().pipe(Effect.provide(layer))
  );
  assert.equal(result.stockAvailable, true);
  assert.equal(result.items[0]?.kind, "approval");
  assert.equal(result.items[0]?.functionId, "mail::send");
  assert.equal(result.items[0]?.namespace, "other");
});

test("blocking expired harness asks remain open and point back to chat", async () => {
  const layer = live((request) => {
    if (request.functionId === "harness::needs-you::list") {
      return { items: [questionSource], revision: 7 };
    }
    if (request.functionId === "harness::ask::list") {
      const { state } = askListInput(request);
      return {
        entries:
          state === "expired" ? [{ ...ordinaryAsk, state: "expired" }] : [],
      };
    }
    throw new Error(`Unexpected call ${request.functionId}`);
  });
  const result = await Effect.runPromise(
    stockItems().pipe(Effect.provide(layer))
  );
  assert.equal(result.stockAvailable, true);
  assert.equal(result.items[0]?.kind, "external");
  assert.equal(result.items[0]?.status, "open");
  assert.equal(result.items[0]?.sessionId, "s1");
  assert.deepEqual(result.items[0]?.prompts, []);
  assert.match(result.items[0]?.body ?? "", /open in chat/iu);
});

test("an ordinary answer is translated to the current harness card", async () => {
  let answered: unknown;
  const layer = live((request) => {
    if (request.functionId === "harness::needs-you::list") {
      return { items: [questionSource], revision: 4 };
    }
    if (request.functionId === "harness::ask::list") {
      return { entries: [ordinaryAsk] };
    }
    if (request.functionId === "harness::ask::answer") {
      answered = request.payload;
      return { ...ordinaryAsk, outcome: "answered", state: "answered" };
    }
    throw new Error(`Unexpected call ${request.functionId}`);
  });
  const result = await Effect.runPromise(
    answerStock({
      id: questionSource.id,
      replies: [{ choices: ["Audio"] }],
    }).pipe(Effect.provide(layer))
  );
  assert.equal(result.id, questionSource.id);
  assert.deepEqual(answered, {
    session_id: "s1",
    question_id: "q1",
    answers: [{ header: "Format", choice: "Audio" }],
    by: { channel: "control-plane" },
  });
  assert.equal(result.status, "answered");
  assert.deepEqual(result.replies, [{ choices: ["Audio"] }]);
});

test.each([
  { ...ordinaryAsk, permission: { kind: "permission" } },
  { ...ordinaryAsk, deliver_to: "acp-example" },
])(
  "special and worker-owned cards stay in the original conversation",
  async (specialAsk) => {
    let answerCalls = 0;
    const layer = live((request) => {
      if (request.functionId === "harness::needs-you::list") {
        return { items: [questionSource], revision: 5 };
      }
      if (request.functionId === "harness::ask::list") {
        return { entries: [specialAsk] };
      }
      if (request.functionId === "harness::ask::answer") {
        answerCalls += 1;
      }
      return failure("already answered", request.functionId);
    });
    const visible = await Effect.runPromise(
      stockItems().pipe(Effect.provide(layer))
    );
    assert.equal(visible.items[0]?.kind, "external");
    assert.deepEqual(visible.items[0]?.prompts, []);
    const result = await Effect.runPromise(
      outcome(
        answerStock({
          id: questionSource.id,
          replies: [{ choices: ["Audio"] }],
        }).pipe(Effect.provide(layer))
      )
    );
    assert.equal(result.tag, "failure");
    assert.ok(result.tag === "failure" && result.error instanceof InboxError);
    assert.equal(answerCalls, 0);
  }
);

test("expired questions refuse an answer before contacting the harness", async () => {
  let answerCalls = 0;
  const expired = { ...ordinaryAsk, expires_at: Date.now() - 1 };
  const layer = live((request) => {
    if (request.functionId === "harness::needs-you::list") {
      return { items: [questionSource], revision: 6 };
    }
    if (request.functionId === "harness::ask::list") {
      return { entries: [expired] };
    }
    if (request.functionId === "harness::ask::answer") {
      answerCalls += 1;
    }
    throw new Error(`Unexpected call ${request.functionId}`);
  });
  const result = await Effect.runPromise(
    outcome(
      answerStock({
        id: questionSource.id,
        replies: [{ choices: ["Audio"] }],
      }).pipe(Effect.provide(layer))
    )
  );
  assert.ok(result.tag === "failure" && result.error.reason === "expired");
  assert.equal(answerCalls, 0);
});

test("a failed stock reservation reports the competing answer", async () => {
  let answerCalls = 0;
  const layer = live((request) => {
    if (request.functionId === "harness::needs-you::list") {
      return { items: [questionSource], revision: 7 };
    }
    if (request.functionId === "harness::ask::list") {
      return { entries: [ordinaryAsk] };
    }
    if (request.functionId === "harness::ask::answer") {
      answerCalls += 1;
      return failure("already answered by control-plane", request.functionId);
    }
    throw new Error(`Unexpected call ${request.functionId}`);
  });
  const result = await Effect.runPromise(
    outcome(
      answerStock({
        id: questionSource.id,
        replies: [{ choices: ["Audio"] }],
      }).pipe(Effect.provide(layer))
    )
  );
  assert.ok(result.tag === "failure" && result.error.reason === "conflict");
  assert.equal(answerCalls, 1);
});

test("two concurrent answers leave the winner to harness state", async () => {
  let reserved = false;
  const layer = live((request) => {
    if (request.functionId === "harness::needs-you::list") {
      return { items: [questionSource], revision: 8 };
    }
    if (request.functionId === "harness::ask::list") {
      return { entries: [ordinaryAsk] };
    }
    if (request.functionId === "harness::ask::answer") {
      if (reserved) {
        return failure("already answered by control-plane", request.functionId);
      }
      reserved = true;
      return { ...ordinaryAsk, outcome: "answered", state: "answered" };
    }
    throw new Error(`Unexpected call ${request.functionId}`);
  });
  const answer = answerStock({
    id: questionSource.id,
    replies: [{ choices: ["Audio"] }],
  }).pipe(Effect.provide(layer));
  const results = await Promise.all([
    Effect.runPromise(outcome(answer)),
    Effect.runPromise(outcome(answer)),
  ]);
  assert.equal(
    results.filter((result) => result.tag === "success").length,
    1,
    JSON.stringify(results)
  );
  const failed = results.find((result) => result.tag === "failure");
  assert.ok(failed?.tag === "failure" && failed.error.reason === "conflict");
});

test("a choice outside the live question is rejected before answering", async () => {
  let answerCalls = 0;
  const layer = live((request) => {
    if (request.functionId === "harness::needs-you::list") {
      return { items: [questionSource], revision: 9 };
    }
    if (request.functionId === "harness::ask::list") {
      return { entries: [ordinaryAsk] };
    }
    if (request.functionId === "harness::ask::answer") {
      answerCalls += 1;
    }
    throw new Error(`Unexpected call ${request.functionId}`);
  });
  const result = await Effect.runPromise(
    outcome(
      answerStock({
        id: questionSource.id,
        replies: [{ choices: ["Video"] }],
      }).pipe(Effect.provide(layer))
    )
  );
  assert.ok(result.tag === "failure" && result.error.reason === "invalid");
  assert.equal(answerCalls, 0);
});

test("a stock answer marked not delivered is reported as a failure", async () => {
  const layer = live((request) => {
    if (request.functionId === "harness::needs-you::list") {
      return { items: [questionSource], revision: 10 };
    }
    if (request.functionId === "harness::ask::list") {
      return { entries: [ordinaryAsk] };
    }
    if (request.functionId === "harness::ask::answer") {
      return { ...ordinaryAsk, outcome: "not_delivered", state: "answered" };
    }
    throw new Error(`Unexpected call ${request.functionId}`);
  });
  const result = await Effect.runPromise(
    outcome(
      answerStock({
        id: questionSource.id,
        replies: [{ choices: ["Audio"] }],
      }).pipe(Effect.provide(layer))
    )
  );
  assert.ok(result.tag === "failure" && result.error.reason === "external");
});
