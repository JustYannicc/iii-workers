// A person's yes and what it was for: not used up on something that was not done, and nothing done
// twice for it. The function that acts is another worker's, which asks who calls before it starts.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import {
  CallFailed,
  call,
  defineFunction,
  implement,
  neverLanded,
  serve,
  testLayer,
} from "iii-effect";
import type { Recognition } from "iii-effect";
import { beforeEach, test } from "vitest";

import {
  describeContract,
  implementDescription,
  NeedsPersonApproval,
  requirePersonApproval,
} from "../src/index.ts";
import { engineInfo, GateStandIn } from "../src/testing.ts";

const Mail = Schema.Struct({ to: Schema.String });
const Sent = Schema.Struct({ sent: Schema.Boolean });

const deliver = defineFunction({
  callerBound: true,
  description: "Hands a mail to the network.",
  error: CallFailed,
  id: "post::deliver",
  input: Mail,
  output: Sent,
});
const look = defineFunction({
  callerBound: true,
  description: "Reads what the mail says now.",
  error: CallFailed,
  id: "post::look",
  input: Mail,
  output: Schema.Struct({}),
  readOnly: true,
});
const send = defineFunction({
  approvalDescribe: "hub::send::describe",
  description: "Sends a mail.",
  error: Schema.Union([NeedsPersonApproval, CallFailed]),
  id: "hub::send",
  input: Mail,
  onBehalf: "sends",
  output: Sent,
});

const failed = (code: string, functionId: string) =>
  new CallFailed({ code, functionId, message: code });

/** How one call of the network's worker goes. */
type Try =
  /** The engine did not say who called: it never started. */
  | "not started"
  | "sent"
  /** It sent, and its answer got lost. */
  | "sent, no answer"
  /** It sent, and then a function it called itself did not start. */
  | "sent, then failed further in"
  /** The same, where further in is this very function, reached again. */
  | "sent, then failed in itself";

const mail = { to: "ada@example.com" };
const gate = new GateStandIn();
const world = { looks: 0, sent: 0, tries: 0 };

beforeEach(() => {
  gate.clear();
  world.looks = 0;
  world.sent = 0;
  world.tries = 0;
  gate.decide("person_allows", "s_1", send.id, mail);
});

/** The harness's call of `hub::send`, while the network's worker goes as `tries` says. */
const sending = async (
  tries: readonly Try[],
  recognised: Recognition = "recognised",
  /** How many looks before the send do not start. */
  unstartedLooks = 0
) => {
  const now = () => tries[world.tries - 1];
  const functions = serve(
    implement(send, (input) =>
      Effect.gen(function* sendMail() {
        yield* requirePersonApproval(send);
        yield* call(look, input);
        return yield* call(deliver, input);
      })
    ),
    implementDescription(
      describeContract(send),
      ({ to }: { to: string }) => `Send a mail to ${to}`
    ),
    implement(look, () => Effect.succeed({})),
    implement(deliver, () =>
      Effect.suspend(() => {
        world.sent += 1;
        const how = now();
        if (how === "sent, then failed further in") {
          return Effect.fail(failed("caller_unanswered", "archive::keep"));
        }
        return how === "sent, then failed in itself"
          ? Effect.fail(failed("caller_unanswered", deliver.id))
          : Effect.succeed({ sent: true });
      })
    ),
    gate.consume,
    engineInfo(true)
  );
  return await Effect.runPromise(
    Effect.result(
      call(send, mail, { metadata: { __harness_session: "s_1" } })
    ).pipe(
      Effect.provide(
        functions.pipe(
          Layer.provideMerge(
            testLayer({
              caller: { recognised, worker: "harness" },
              intercept: ({ functionId }, proceed) => {
                if (functionId === look.id) {
                  world.looks += 1;
                  return world.looks > unstartedLooks
                    ? proceed
                    : Effect.fail(failed("caller_unanswered", look.id));
                }
                if (functionId !== deliver.id) {
                  return proceed;
                }
                world.tries += 1;
                if (now() === "not started") {
                  return Effect.fail(failed("caller_unanswered", deliver.id));
                }
                return now() === "sent, no answer"
                  ? proceed.pipe(
                      Effect.andThen(Effect.fail(failed("TIMEOUT", deliver.id)))
                    )
                  : proceed;
              },
            })
          )
        )
      )
    )
  );
};

test("a yes is not lost on a look that did not start: the same look goes again, and it is sent once", async () => {
  const result = await sending(["sent"], "recognised", 2);
  assert.equal(result._tag, "Success");
  assert.deepEqual(world, { looks: 3, sent: 1, tries: 1 });
  assert.equal(gate.asked.length, 1, "one yes, asked for once");
});

test("a look that never starts is given up on, and nothing was sent", async () => {
  const result = await sending(["sent"], "recognised", 9);
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "caller_unanswered");
  assert.equal(result.failure.functionId, look.id);
  assert.deepEqual(world, { looks: 3, sent: 0, tries: 0 });
});

test("a send that did not start is not made again without a look, and the next one needs a yes of its own", async () => {
  const result = await sending(["not started", "sent"]);
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "caller_unanswered");
  assert.equal(result.failure.functionId, deliver.id);
  assert.deepEqual(world, { looks: 1, sent: 0, tries: 1 });

  const again = await sending(["sent", "sent"]);
  assert.ok(again._tag === "Failure");
  assert.ok(again.failure instanceof NeedsPersonApproval);
  assert.equal(world.sent, 0);
});

test.each([
  "sent, no answer",
  "sent, then failed further in",
  "sent, then failed in itself",
] as const)("what may have been sent is never sent again: %s", async (how) => {
  const result = await sending([how, "sent"]);
  assert.ok(result._tag === "Failure");
  assert.equal(neverLanded(result.failure, send), false);
  assert.equal(neverLanded(result.failure, deliver), false);
  assert.deepEqual(world, { looks: 1, sent: 1, tries: 1 });
});

test("a yes stays when the engine does not say who asks for it, and counts once at the next call", async () => {
  const refused = await sending(["sent"], "unanswered");
  assert.ok(refused._tag === "Failure");
  assert.ok(refused.failure instanceof NeedsPersonApproval);
  assert.equal(refused.failure.reason, "caller_unnamed");
  assert.deepEqual(world, { looks: 0, sent: 0, tries: 0 });
  assert.equal(gate.size, 1);

  const sent = await sending(["sent"]);
  assert.equal(sent._tag, "Success");
  const again = await sending(["sent", "sent"]);
  assert.equal(again._tag, "Failure");
  assert.deepEqual(world, { looks: 1, sent: 1, tries: 1 });
});
