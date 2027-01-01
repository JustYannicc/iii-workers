// Only the send-as list can ask the API. The send itself and any questions go to the tool.
import "iii-effect/private";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import { request } from "connect/contracts";
import { askedAtEveryStep, toolReply, toolStandIn } from "connect/testing";
import type { ToolReply } from "connect/testing";
import { Effect, Result } from "effect";
import {
  gmailTools as published,
  googleBlocked,
  googleDeclined,
  googleRefusal,
} from "google-suite/testing/tools";
import { call, CallFailed, CurrentInvocation } from "iii-effect";
import { test } from "vitest";

import { listSendAs, sendMessage } from "../src/contracts.ts";
import { gmailTools as tools } from "../src/tools.ts";
import { once } from "./gate.ts";
import { gmail, ok, refused } from "./harness.ts";

const MAIL = {
  account: "work",
  body: "Shall we meet?\n\nBo",
  from: "team@example.com",
  subject: "Lunch",
  to: ["Ada <ada@example.com>"],
};
const REPLY = {
  ...MAIL,
  from: "Bo <team@example.com>",
  to: ['"Lovelace, Ada" <ada@example.com>', "tom@example.com"],
  cc: ["Cy <cy@example.com>"],
  bcc: ["Dee <dee@example.com>"],
  reply_to_message_id: "original",
};
const PRIMARY = { sendAsEmail: "work@example.com", isPrimary: true };
const DEFAULT = { sendAsEmail: MAIL.from, isDefault: true, displayName: "Bo" };
const ALIASES = { sendAs: [PRIMARY, DEFAULT] };
const LOOK = {
  account: MAIL.account,
  method: "GET",
  path: "/gmail/v1/users/me/settings/sendAs",
  service: "gmail",
};
const REQUEST = {
  ...LOOK,
  instead_of_tools: { function: listSendAs.id, reason: "no_tool" },
};
const SENT = { id: "m1", threadId: "t1" };
const answer = () => toolReply.answers(SENT);

const sending = (reply: ToolReply, read = ok(ALIASES)) => {
  const stand = toolStandIn({ answer: () => reply, published, tools });
  const calls: unknown[] = [];
  const worker = gmail(() => read, {
    door: stand.door,
    onTools: ["work"],
    intercept: ({ dispatch, functionId, payload }, proceed) => {
      if (functionId === listSendAs.id) {
        calls.push({ dispatch, payload });
      }
      if (functionId === request.id) {
        calls.push(payload);
      }
      return proceed;
    },
  });
  const checked = () => {
    assert.deepEqual(stand.faults, []);
    assert.deepEqual(worker.sent, [LOOK]);
    assert.deepEqual(calls, [
      { dispatch: "remote", payload: { account: "work" } },
      REQUEST,
    ]);
  };
  return { worker, checked, sent: stand.sent };
};

test("the approved mail goes out once after checking the default alias through the engine", async () => {
  const { worker, checked, sent } = sending(answer());
  const result = await worker.run(once(sendMessage, MAIL));
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(result.success, {
    id: "m1",
    thread_id: "t1",
    label_ids: [],
  });
  assert.deepEqual(sent, [
    {
      account: "work",
      tool: "send_message",
      arguments: {
        body: MAIL.body,
        subject: MAIL.subject,
        includeSignature: false,
        to: ["ada@example.com"],
      },
    },
  ]);
  checked();
  assert.doesNotMatch(
    JSON.stringify(await worker.eventOf(sendMessage.id)),
    /@example|Lunch|meet/u
  );
});

test("a reply keeps just the approved addresses, copies and blind copies, with no signature", async () => {
  const { worker, checked, sent } = sending(
    toolReply.answers({ ...SENT, labelIds: ["SENT"] })
  );
  const result = await worker.run(once(sendMessage, REPLY));
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(result.success.label_ids, ["SENT"]);
  assert.deepEqual(sent, [
    {
      account: "work",
      tool: "send_message",
      arguments: {
        body: MAIL.body,
        subject: MAIL.subject,
        includeSignature: false,
        replyToMessageId: "original",
        to: ["ada@example.com", "tom@example.com"],
        cc: ["cy@example.com"],
        bcc: ["dee@example.com"],
      },
    },
  ]);
  checked();
});

test.each([
  [PRIMARY.sendAsEmail, ok(ALIASES), /default shown by gmail::send-as::list/u],
  ["Other <team@example.com>", ok(ALIASES), /different sender name/u],
  [MAIL.from, ok({ sendAs: [PRIMARY] }), /one default/u],
  [
    MAIL.from,
    ok({ sendAs: [DEFAULT, { ...PRIMARY, isDefault: true }] }),
    /one default/u,
  ],
  [MAIL.from, ok({ sendAs: [{ isDefault: true }] }), /could not be read/u],
  [MAIL.from, refused(403, "private"), /could not be read/u],
] as const)(
  "no send without one matching default address (%#)",
  async (from, read, reason) => {
    const { worker, checked, sent } = sending(answer(), read);
    const result = await worker.run(once(sendMessage, { ...MAIL, from }));
    assert.ok(Result.isFailure(result));
    assert.match(result.failure.message, reason);
    assert.match(result.failure.message, /Nothing was sent/u);
    assert.doesNotMatch(result.failure.message, /@example|private|Lunch/u);
    assert.deepEqual(sent, []);
    checked();
  }
);

test("if the engine refuses the send-as list, nothing goes out", async () => {
  const stand = toolStandIn({ answer, published, tools });
  const worker = gmail(() => ok(ALIASES), {
    door: stand.door,
    onTools: ["work"],
    intercept: ({ functionId }, proceed) =>
      functionId === listSendAs.id
        ? Effect.fail(
            new CallFailed({
              functionId,
              code: "FORBIDDEN",
              message: "private",
            })
          )
        : proceed,
  });
  const result = await worker.run(once(sendMessage, MAIL));
  assert.ok(Result.isFailure(result));
  assert.equal(result.failure._tag, "ServiceUnavailable");
  assert.match(result.failure.message, /Nothing was sent/u);
  assert.doesNotMatch(result.failure.message, /private/u);
  assert.deepEqual([...worker.sent, ...stand.sent, ...stand.faults], []);
});

test("the approval comes before looking up the account", async () => {
  let asked = false;
  const worker = gmail(() => ok({}), {
    wayAt: () => {
      asked = true;
      return "tools";
    },
  });
  const result = await worker.run(call(sendMessage, MAIL));
  assert.ok(Result.isFailure(result));
  assert.equal(result.failure._tag, "NeedsPersonApproval");
  assert.equal(asked, false);
  assert.deepEqual(worker.sent, []);
});

test.each([
  [googleDeclined, false],
  [googleBlocked, false],
  [toolReply.http(429), true],
  [googleRefusal(429, "RESOURCE_EXHAUSTED"), true],
  [toolReply.breaks, true],
  [toolReply.answers({ id: "m1" }), true],
  [toolReply.answers({ id: "", threadId: "t1" }), true],
] as const)(
  "one attempt, with a warning to look under Sent only if delivery is unclear (%#)",
  async (reply, unclear) => {
    const { worker, checked, sent } = sending(reply);
    const result = await worker.run(once(sendMessage, MAIL));
    assert.ok(Result.isFailure(result));
    assert.equal(
      /under Sent in Gmail/u.test(result.failure.message),
      unclear,
      result.failure.message
    );
    assert.equal(
      "may_have_run" in result.failure && result.failure.may_have_run,
      unclear
    );
    assert.equal(sent.length, 1);
    checked();
  }
);

test("the default is read again after a question and a changed address stops the send", async () => {
  let asked = false;
  const stand = toolStandIn({
    answer,
    published,
    tools,
    asks: () => {
      if (asked) {
        return false;
      }
      asked = true;
      return true;
    },
  });
  const worker = gmail(
    () => ok(asked ? { sendAs: [{ ...PRIMARY, isDefault: true }] } : ALIASES),
    { door: stand.door, onTools: ["work"] }
  );
  const first = await worker.run(once(sendMessage, MAIL));
  assert.ok(Result.isFailure(first));
  assert.equal(first.failure._tag, "QuestionOpen");
  const again = await worker.run(once(sendMessage, MAIL));
  assert.ok(Result.isFailure(again));
  assert.equal(again.failure._tag, "InvalidMessage");
  assert.deepEqual(worker.sent, [LOOK, LOOK]);
  assert.deepEqual([...stand.sent, ...stand.faults], []);
});

test("after Google's question the sender is checked twice and the mail goes out once", async () => {
  const reads: number[] = [];
  assert.equal(tools.marks.send_message, "once");
  assert.equal(
    await askedAtEveryStep(sendMessage, REPLY, {
      answer,
      published,
      tools,
      calling: once,
      world: (door) => {
        const index = reads.push(0) - 1;
        return gmail(() => ok({}), {
          door,
          isDoorAll: true,
          route: "tools",
          // Leave every other request, including the helper's probe, to its refusing door.
          intercept: ({ functionId, payload }, proceed) => {
            if (
              functionId !== request.id ||
              !isDeepStrictEqual(payload, REQUEST)
            ) {
              return proceed;
            }
            return Effect.gen(function* permittedRead() {
              if ((yield* CurrentInvocation)?.functionId !== listSendAs.id) {
                return yield* proceed;
              }
              reads[index] = (reads[index] ?? 0) + 1;
              return { account: MAIL.account, ...ok(ALIASES) };
            });
          },
        });
      },
    }),
    1
  );
  // The plain run, then the run Google stopped and its continuation.
  assert.deepEqual(reads, [1, 2]);
});
