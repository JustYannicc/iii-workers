// The person who approves where sign-ins go judges by the address alone, so a new one is given, and
// read, just as a browser writes it out. Whom a call is about is said with what is odd about the
// letters of their address.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { isWrittenOut, WRITTEN_OUT } from "../src/addresses.ts";
import {
  createOAuthClient,
  describeApplyMacro,
  describeDeleteApiToken,
  describeDeleteOAuthClient,
  describeRevokeOAuthToken,
  describeUpdateOAuthClient,
  describeUpdateTicket,
  updateOAuthClient,
} from "../src/contracts.ts";
import { changes as asked } from "./changes.ts";
import { allowed, linesOf } from "./gate.ts";
import { ok } from "./harness.ts";

/** An address whose host has a Cyrillic letter for its first one, and how a browser writes it. */
const OTHER_LETTERS = "https://\u0430pp.example.com/back";
const AS_A_BROWSER_HAS_IT = "https://xn--pp-6kc.example.com/back";
const OLD = "https://old.example.com/back";
const client = { id: 9, name_now: "Support" };

test("a new address is one somebody can judge by reading it", () => {
  // What stands first is a user name, and no host.
  const named = new URL("https://else.example.com/back");
  named.username = "app.example.com";
  for (const address of [
    "https://app.example.com",
    "https://app.example.com/back?to=%D0%B0",
    AS_A_BROWSER_HAS_IT,
    "http://localhost:3000/back",
    "http://127.0.0.1/back",
  ]) {
    assert.ok(isWrittenOut(address), address);
  }
  for (const address of [
    OTHER_LETTERS,
    "https://app.example.com/b\u0430ck",
    "https://app.example.com/ba\u2028ck",
    named.href,
    String.raw`https://app.example.com\@else.example.com/back`,
    "http://app.example.com/back",
    "http://localhost.example.com/back",
    "data:text/html,back",
    "app://back",
    "app.example.com/back",
    "",
  ]) {
    assert.ok(!isWrittenOut(address), address);
  }
});

test("a client is given no address with other letters, and the person is told why", async () => {
  const input = {
    ...client,
    redirect_uris: [OTHER_LETTERS],
    redirect_uris_now: [OLD],
  };
  assert.ok(!Schema.is(updateOAuthClient.input)(input));
  assert.deepEqual(await linesOf(describeUpdateOAuthClient, [input]), [
    `This will be refused: ${WRITTEN_OUT}`,
  ]);
  const made = { identifier: "a", name: "A", store_as: "A_SECRET" };
  const isMade = Schema.is(createOAuthClient.input);
  assert.ok(isMade({ ...made, redirect_uris: [AS_A_BROWSER_HAS_IT] }));
  assert.ok(!isMade({ ...made, redirect_uris: [OTHER_LETTERS] }));
});

test("the person reads an address's host in its xn-- form, one the client has too", async () => {
  const [added = "", gone = ""] = await linesOf(describeUpdateOAuthClient, [
    {
      ...client,
      redirect_uris: [AS_A_BROWSER_HAS_IT],
      redirect_uris_now: [OLD],
    },
    {
      ...client,
      redirect_uris: [OLD],
      redirect_uris_now: [OLD, OTHER_LETTERS],
    },
  ]);
  assert.ok(added.includes(`send sign-ins to "${AS_A_BROWSER_HAS_IT}"`), added);
  assert.ok(gone.includes(`NO LONGER to "${AS_A_BROWSER_HAS_IT}"`), gone);
});

test("an address the client has already stays, however it is written", async () => {
  const now = [OTHER_LETTERS, "http://intranet.example.com/back"];
  const { changes, failure } = await allowed(
    updateOAuthClient,
    { ...client, redirect_uris: [...now, OLD], redirect_uris_now: now },
    () =>
      ok({
        client: {
          id: 9,
          identifier: "agents",
          name: "Support",
          redirect_uri: now,
        },
      })
  );
  assert.equal(failure, undefined);
  assert.deepEqual(changes[0]?.body, {
    client: { name: "Support", redirect_uri: [...now, OLD] },
  });
});

test("no line leaves out that a letter in a person's address is another one", async () => {
  // Where a client sends people back to stands as a browser writes it, as the tests above have it.
  const rows = asked.filter(({ id }) => id !== updateOAuthClient.id);
  const problems = await Promise.all(
    rows.map(async (one) => await one.unmarked())
  );
  // A call whose line has no room for the words is refused, which leaves nothing out.
  assert.deepEqual(
    problems.flat().filter((problem) => problem.includes("does not say")),
    []
  );
});

const ODD = "di@ex\u0430mple.com";
const SAID = `"${ODD}" (CYRILLIC \u0430)`;

test("whom a ticket is assigned to, and whose access ends, is said with what is odd about it", async () => {
  const [assigned = ""] = await linesOf(describeUpdateTicket, [
    {
      assignee_email: ODD,
      assignee_id: 42,
      id: 7,
      requester_now: "ada@example.com",
      subject_now: "Printer jam",
    },
  ]);
  assert.ok(assigned.includes(`assignee ${SAID} (42)`), assigned);
  const [token = ""] = await linesOf(describeDeleteApiToken, [
    {
      assigned_to_now: ODD,
      created_now: "2026-01-01",
      description_now: "Support",
      id: 4,
      made_by_now: ODD,
    },
  ]);
  assert.ok(token.includes(` by ${SAID} for ${SAID}, `), token);
  const [made = ""] = await linesOf(describeDeleteOAuthClient, [
    { id: 9, identifier_now: "agents", made_by_now: ODD, name_now: "Support" },
  ]);
  assert.ok(made.includes(`made by ${SAID}: `), made);
  // Somebody Zendesk has no address of is said by name, in whatever letters it has.
  const ends = await linesOf(
    describeRevokeOAuthToken,
    [ODD, "\u0410\u0434\u0430"].map((user_email) => ({
      client_name: "Support",
      id: 5,
      user_email,
    }))
  );
  assert.ok(
    ends[0]?.startsWith(`End the sign-in of ${SAID} through `) === true
  );
  assert.ok(
    ends[1]?.startsWith('End the sign-in of "\u0410\u0434\u0430" through ') ===
      true
  );
});

/** What the person reads of a macro that does just this. */
const lineWith = async (changed: string) => {
  const [line = ""] = await linesOf(describeApplyMacro, [
    {
      changes: [changed],
      comment: null,
      id: 3,
      left_out: [],
      macro_name: "Thank",
      requester_now: "ada@example.com",
      subject_now: "Printer jam",
      ticket_id: 7,
    },
  ]);
  return line;
};

test("the people a macro sets are said with what is odd about them, and its other words as they are", async () => {
  for (const [change, said] of [
    [`assignee "${ODD}"`, `assignee ${SAID}`],
    [
      `copied in "bo@example.com", "${ODD}"`,
      `copied in "bo@example.com", ${SAID}`,
    ],
    [
      `followers nobody and no longer "${ODD}"`,
      `followers nobody and no longer ${SAID}`,
    ],
    [`add tags "${ODD}"`, `add tags "${ODD}"`],
    ['assignee "a \\"b\\""', 'assignee "a \\"b\\""'],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const line = await lineWith(change);
    assert.ok(line.includes(`: ${said}. `), line);
  }
});
