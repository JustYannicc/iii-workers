// A draft looked at and sent through Google's own tools: behind the same door as the API's way, with
// the same four results, and with nothing asked of the API.
import "iii-effect/private";
import assert from "node:assert/strict";

import { ServiceRefused, ServiceUnavailable } from "connect/service";
import { toolReply, toolStandIn } from "connect/testing";
import type { ToolReply, ToolSent } from "connect/testing";
import { asRun, Route } from "connect/tools";
import { Effect } from "effect";
import {
  gmailTools as published,
  googleBlocked,
  googleDeclined,
  googleRefusal,
} from "google-suite/testing/tools";
import { asUnit } from "iii-effect";
import { test } from "vitest";

import { NotShownWhole } from "../src/asks.ts";
import { DraftNotFound, NotWhatWasApproved } from "../src/contracts.ts";
import { lookFirst, sendApproved } from "../src/send-approved.ts";
import { onRoute } from "../src/send-by-tools.ts";
import { gmailTools as tools } from "../src/tools.ts";
import { DRAFT, SENDABLE } from "./drafts-there.ts";
import { FROM_HARNESS } from "./gate.ts";
import { gmail } from "./harness.ts";

const APPROVED = { message_id: "m9" };
const SHOWN = toolReply.answers({ id: "r1", messageId: "m9" });
const SENT = { id: "m10", labelIds: ["SENT"], threadId: "t9" };

/** Sends one draft on the tools' way, the look and the send answered so. */
const sending = async (
  send: ToolReply,
  {
    approved = APPROVED,
    asks = () => false,
    look = SHOWN,
  }: {
    readonly approved?: Parameters<typeof sendApproved>[0]["approved"];
    readonly asks?: (sent: ToolSent) => boolean;
    readonly look?: ToolReply;
  } = {}
) => {
  const { door, faults, sent } = toolStandIn({
    answer: ({ tool }) => (tool === "get_draft" ? look : send),
    asks,
    // Outside an invocation a call is the harness's here.
    owner: FROM_HARNESS.caller.worker,
    published,
    tools,
  });
  const { run, sent: toApi } = gmail(() => DRAFT, { door });
  const result = await run(
    Effect.gen(function* one() {
      return yield* sendApproved({
        account: "work",
        approved,
        id: "r1",
        ...(yield* onRoute),
      });
    }).pipe(
      asRun,
      asUnit("test.send", {}),
      Effect.provideService(Route, "tools")
    )
  );
  assert.deepEqual(toApi, []);
  return { faults, result, sent, tools: sent.map(({ tool }) => tool) };
};

/** What an address of Google's that is not there answers: the very words of the API. */
const API_404 = toolReply.http(404, {
  error: { code: 404, message: "Not found.", status: "NOT_FOUND" },
});
const BOTH = ["get_draft", "send_message"];

test("the draft is looked at without its words, then sent as it is, once", async () => {
  const { faults, result, sent } = await sending(toolReply.answers(SENT));
  assert.ok(result._tag === "Success", String(result));
  assert.deepEqual(result.success, {
    message: { id: "m10", label_ids: ["SENT"], thread_id: "t9" },
    result: "sent",
  });
  assert.deepEqual(sent, [
    {
      account: "work",
      arguments: { draftId: "r1", messageFormat: "METADATA_ONLY" },
      // Never what an earlier run saw: the draft may have been edited since.
      fresh: true,
      tool: "get_draft",
    },
    { account: "work", arguments: { draftId: "r1" }, tool: "send_message" },
  ]);
  assert.deepEqual(faults, []);
});

test.each([
  ["a question", toolReply.asks, "not_sent"],
  ["the person's no", googleDeclined, "not_sent"],
  ["an administrator's no", googleBlocked, "not_sent"],
  ["a 403", googleRefusal(403, "PERMISSION_DENIED"), "not_sent"],
  ["a 401", toolReply.http(401), "not_sent"],
  ["no connection", toolReply.unreachable, "not_sent"],
  ["the tool's own not found", googleRefusal(404, "NOT_FOUND"), "draft_gone"],
  [
    "a 404 of the tool's without that code",
    googleRefusal(404, "OTHER"),
    "not_sent",
  ],
  ["a 404 of the address", toolReply.http(404), "not_sent"],
  ["a 404 of the address, said as the API says it", API_404, "not_sent"],
  ["an unknown method", toolReply.rpcError(-32_601, 404), "not_sent"],
  [
    "the tool's own 429",
    googleRefusal(429, "RESOURCE_EXHAUSTED"),
    "may_have_gone_out",
  ],
  ["a 429", toolReply.http(429), "may_have_gone_out"],
  [
    "words nobody knows",
    toolReply.fails("Something else."),
    "may_have_gone_out",
  ],
  ["no whole answer", toolReply.breaks, "may_have_gone_out"],
  ["no data", toolReply.result({ content: [] }), "may_have_gone_out"],
  ["half its data", toolReply.answers({ id: "m10" }), "may_have_gone_out"],
] as const)(
  "a send answered with %s is asked for once",
  async (_, reply, expected) => {
    const { result, tools: called } = await sending(reply);
    assert.ok(result._tag === "Success", String(result));
    assert.equal(result.success.result, expected);
    assert.deepEqual(called, BOTH);
  }
);

test("a draft that is not what was approved, or not shown as it is, is not sent", async () => {
  for (const { approved, failure, look } of [
    {
      failure: NotWhatWasApproved,
      look: toolReply.answers({ id: "r1", messageId: "m8" }),
    },
    { failure: NotWhatWasApproved, look: toolReply.answers({ id: "r1" }) },
    {
      approved: { message_id: undefined },
      failure: NotWhatWasApproved,
      look: toolReply.answers({ id: "r1" }),
    },
    { failure: DraftNotFound, look: googleRefusal(404, "NOT_FOUND") },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one send after the other.
    const { result, tools: called } = await sending(toolReply.answers(SENT), {
      look,
      ...(approved !== undefined && { approved }),
    });
    assert.ok(
      result._tag === "Failure" && result.failure instanceof failure,
      String(result)
    );
    assert.deepEqual(called, ["get_draft"]);
  }
});

test("a look at an address that is not there says nothing of the draft", async () => {
  for (const look of [
    toolReply.http(404),
    API_404,
    toolReply.rpcError(-32_601, 404),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one send after the other.
    const { result, tools: called } = await sending(toolReply.answers(SENT), {
      look,
    });
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "ServiceUnavailable");
    assert.deepEqual(called, ["get_draft"]);
  }
});

test("a draft approved by what it says is refused before anything is asked", async () => {
  const { result, sent } = await sending(toolReply.answers(SENT), {
    approved: { sendable: SENDABLE },
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotShownWhole
  );
  assert.deepEqual(sent, []);
});

test("a question at the look or at the send leaves the mail unsent", async () => {
  const atLook = await sending(toolReply.answers(SENT), { asks: () => true });
  assert.ok(atLook.result._tag === "Failure");
  assert.equal(atLook.result.failure._tag, "QuestionOpen");
  assert.deepEqual(atLook.tools, []);
  const atSend = await sending(toolReply.answers(SENT), {
    asks: ({ tool }) => tool === "send_message",
  });
  assert.ok(atSend.result._tag === "Success");
  assert.equal(atSend.result.success.result, "not_sent");
  assert.deepEqual(atSend.tools, ["get_draft"]);
});

test("What to do before a mail is sent again keeps that it may have gone out", () => {
  const refused = new ServiceRefused({
    may_have_run: true,
    reason: "It broke.",
    service: "Gmail",
    status: 500,
  });
  const lost = new ServiceUnavailable({
    may_have_run: true,
    reason: "No answer came.",
    service: "gmail",
  });
  for (const why of [refused, lost]) {
    const said = lookFirst(why);
    assert.match(said.message, /under Sent in Gmail/u);
    assert.equal(said.message.match(/\blook/giu)?.length, 1, said.message);
    assert.doesNotMatch(said.message, /\.\./u);
    assert.ok("may_have_run" in said && said.may_have_run);
  }
});
