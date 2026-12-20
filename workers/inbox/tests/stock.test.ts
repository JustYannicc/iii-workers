import assert from "node:assert/strict";

import { Effect } from "effect";
import type * as Schema from "effect/Schema";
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
  summary: "Send a draft",
  arguments_excerpt: { to: "[redacted]", subject: "Example" },
  pending_at: 200,
  depth: 0,
  kind: "function",
};

type Request = Parameters<NonNullable<TestLayerOptions["intercept"]>>[0];
type MockResponse = Schema.Json | CallFailed;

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
  assert.equal(result.length, 3);
  assert.deepEqual(result[0]?.prompts, [
    {
      label: "Format",
      choices: ["Text", "Audio"],
      multiple: false,
      freeText: true,
    },
  ]);
  assert.equal(result[0]?.kind, "agent");
  assert.equal(result[0]?.asker, "agent-profile");
  assert.equal(result[1]?.kind, "external");
  assert.deepEqual(result[1]?.prompts, []);
  assert.equal(result[2]?.kind, "approval");
  assert.equal(result[2]?.functionId, "mail::send");
  assert.equal(result[2]?.sessionId, "s2");
  assert.equal(result[2]?.functionCallId, "c2");
  assert.equal(result[2]?.namespace, "default");
  assert.equal(result[2]?.asker, "Draft assistant");
  assert.equal(result[2]?.title, "Send a draft");
  assert.match(result[2]?.body ?? "", /arguments \(redacted\)/iu);
  assert.deepEqual(result[2]?.prompts, []);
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
    assert.equal(visible[0]?.kind, "external");
    assert.deepEqual(visible[0]?.prompts, []);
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
