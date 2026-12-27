// What the person reads before SimpleLogin mails an address a link, and what a caller is told of a
// change that was made but could not be read back.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Layer } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { REFUSED } from "person-approval/line";
import { unmarkedAddresses, unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  createMailbox,
  describeCreateMailbox,
  describeUpdateMailbox,
  NotWhatWasApproved,
  UnexpectedAnswer,
  updateMailbox,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import {
  approvedCall,
  fromSession,
  gate,
  standIn,
  success,
} from "./support.ts";

const { run } = standIn();
const lineOf =
  <I>(
    describe: FunctionSpec<
      { readonly arguments: I },
      { readonly summary: string },
      never
    >
  ) =>
  async (input: I) =>
    success(await run(call(describe, { arguments: input }))).summary;

const TOO_LONG = `${"a".repeat(240)}@example.com`;
const changing = { email_now: "old@example.com", id: 7 };
const WORDS =
  "ada@example.com as a SimpleLogin mailbox; nothing is mailed. Not eve@example.org";

test("the person adding a mailbox reads its address, and what is odd about it", async () => {
  const line = lineOf(describeCreateMailbox);
  assert.equal(
    await line({ email: "new@example.com" }),
    'Add "new@example.com" as a SimpleLogin mailbox. SimpleLogin mails that address a link to verify. As default account'
  );
  assert.match(
    await line({ email: "ada@ex\u0430mple.com" }),
    /^Add "ada@ex\u0430mple\.com" \(CYRILLIC \u0430\) as/u
  );
  const words = await line({ email: WORDS });
  assert.ok(words.startsWith(`Add ${JSON.stringify(WORDS)}`), words);
});

test("an address with no room in the line is refused before anything is sent", async () => {
  const { run: ask, sent } = standIn();
  const input = { account: "work", email: TOO_LONG };
  const why = `${REFUSED}the address is too long for one line: let them do it on SimpleLogin's site`;
  assert.equal(await lineOf(describeCreateMailbox)(input), why);
  assert.equal(
    await lineOf(describeUpdateMailbox)({ ...changing, ...input }),
    why
  );
  const result = await ask(call(createMailbox, input, fromSession));
  assert.ok(result._tag === "Failure");
  assert.notEqual(result.failure._tag, "NeedsPersonApproval");
  assert.deepEqual(sent, []);
});

test("a change that names none is refused", async () => {
  const { run: ask, sent } = standIn();
  assert.equal(
    await lineOf(describeUpdateMailbox)(changing),
    `${REFUSED}it names no change: give default, email or cancel_email_change`
  );
  const result = await ask(call(updateMailbox, changing, fromSession));
  assert.ok(result._tag === "Failure");
  assert.notEqual(result.failure._tag, "NeedsPersonApproval");
  assert.deepEqual(sent, []);
});

test("a new address and a cancelled change in one call are refused", async () => {
  const { run: ask, sent } = standIn();
  const both = {
    ...changing,
    cancel_email_change: true,
    email: "new@example.com",
  } as const;
  assert.equal(
    await lineOf(describeUpdateMailbox)(both),
    `${REFUSED}send either email or cancel_email_change: together, SimpleLogin cancels the new address at once`
  );
  const result = await ask(call(updateMailbox, both, fromSession));
  assert.ok(result._tag === "Failure");
  assert.notEqual(result.failure._tag, "NeedsPersonApproval");
  assert.deepEqual(sent, []);
});

test("every field of a new or changed mailbox is in its line, and each address says what is odd", async () => {
  const long = `${"a".repeat(40)}@mail.of.a.long.example.com`;
  const added = {
    contract: createMailbox,
    lineOf: lineOf(describeCreateMailbox),
  };
  const changed = {
    contract: updateMailbox,
    lineOf: lineOf(describeUpdateMailbox),
  };
  assert.deepEqual(
    [
      ...(await unshownFields({
        ...added,
        crowd: { account: "a".repeat(32) },
        held: {},
        plain: { email: "new@example.com" },
        samples: [{ account: "work" }, { email: "new@example.org" }],
      })),
      ...(await unshownFields({
        ...changed,
        crowd: { account: "a".repeat(32), email_now: long },
        held: { id: "email_now, which has to be that mailbox's address" },
        plain: { ...changing, default: true },
        samples: [
          { account: "work" },
          { cancel_email_change: true },
          { email: "new@example.com" },
          { email: "new@example.org" },
          { email_now: "old@example.org" },
        ],
      })),
      ...(await unmarkedAddresses({
        ...added,
        calls: [{ email: "new@example.com" }],
      })),
      ...(await unmarkedAddresses({
        ...changed,
        calls: [{ ...changing, default: true, email: "new@example.com" }],
      })),
    ],
    []
  );
});

test("the person changing a mailbox reads which one, by its address now", async () => {
  assert.equal(
    await lineOf(describeUpdateMailbox)({
      ...changing,
      default: true,
      email: "new@example.com",
    }),
    'Change the SimpleLogin mailbox "old@example.com": its address becomes "new@example.com", once the link SimpleLogin mails there is clicked, it becomes the default. As default account (7)'
  );
});

test("an approved change of an id that is another mailbox's, or none's, changes nothing", async () => {
  const { run: ask, sent } = standIn();
  const ended = await Promise.all(
    [
      { email_now: "me@example.com", id: 2 },
      { email_now: "other@example.com", id: 99 },
    ].map(
      async (input) =>
        await ask(approvedCall(updateMailbox, { ...input, default: true }))
    )
  );
  for (const result of ended) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved,
      JSON.stringify(result)
    );
    // A failure ends up in traces: it never holds an address.
    assert.doesNotMatch(JSON.stringify(result.failure), /@/u);
  }
  assert.ok(sent.every(({ method }) => method === "GET"));
});

test("a change that was made is never told as not reached when the list after it fails", async () => {
  gate.clear();
  let isChanged = false;
  const { run: ask, sent } = withConnect(
    Layer.mergeAll(functions, serve(gate.consume)),
    (request) => {
      if (request.method === "PUT") {
        isChanged = true;
        return { body: { updated: true }, status: 200 };
      }
      return isChanged
        ? { body: { error: "busy" }, status: 503 }
        : standIn().fake.answer(request);
    },
    { caller: { worker: "harness" }, service: service.service }
  );
  const result = await ask(
    approvedCall(updateMailbox, {
      default: true,
      email_now: "other@example.com",
      id: 2,
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer,
    JSON.stringify(result)
  );
  assert.match(result.failure.message, /mailbox 2 was changed/u);
  assert.equal(sent.filter(({ method }) => method === "PUT").length, 1);
});
