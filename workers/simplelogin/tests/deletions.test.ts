// Deleting an alias, a contact or a mailbox: nothing is sent without the person's approval of
// exactly that call, nothing goes when the id is not what they read about, and what they read.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { REFUSED } from "person-approval/line";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  deleteAlias,
  deleteContact,
  deleteMailbox,
  describeDeleteAccount,
  describeDeleteAlias,
  describeDeleteContact,
  describeDeleteMailbox,
} from "../src/contracts.ts";
import {
  approvedCall,
  fromSession,
  gate,
  standIn,
  success,
} from "./support.ts";

/** A SimpleLogin with one alias and 21 contacts of it, the last on the second page. */
const withContacts = () => {
  const worker = standIn();
  const alias = worker.fake.make("shop@example.net", {}, [2], undefined);
  for (let at = 0; at <= 20; at += 1) {
    worker.fake.contacts.push({
      alias_id: alias.id,
      block_forward: false,
      contact: `someone${at}@example.org`,
      id: 500 + at,
    });
  }
  return { ...worker, alias };
};

const deletions = (aliasId: number) => {
  const alias = { email_now: "shop@example.net", id: aliasId };
  const contact = {
    alias_id: aliasId,
    alias_now: "shop@example.net",
    contact_now: "someone20@example.org",
    id: 520,
  };
  const mailbox = { aliases_now: 1, email_now: "other@example.com", id: 2 };
  return { alias, contact, mailbox };
};

test("nothing is deleted, or even read, without the person's approval of exactly that call", async () => {
  const { alias, run, sent } = withContacts();
  const { alias: one, contact, mailbox } = deletions(alias.id);
  gate.clear();
  gate.allow(deleteAlias, { ...one, email_now: "other@example.net" }, "s_1");
  for (const result of [
    await run(call(deleteAlias, one, fromSession)),
    await run(call(deleteContact, contact, fromSession)),
    await run(call(deleteMailbox, mailbox, fromSession)),
  ]) {
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "NeedsPersonApproval");
  }
  assert.deepEqual(sent, []);
});

test("nothing is deleted when the id is not what the person read about", async () => {
  const { alias, run, sent } = withContacts();
  const { alias: one, contact, mailbox } = deletions(alias.id);
  const wrong: readonly [
    Effect.Effect<unknown, { readonly _tag: string }, IIIWorker>,
    string,
  ][] = [
    [
      approvedCall(deleteAlias, { ...one, email_now: "x@example.net" }),
      "alias",
    ],
    [
      approvedCall(deleteContact, { ...contact, alias_now: "x@example.net" }),
      "alias",
    ],
    [
      approvedCall(deleteContact, { ...contact, contact_now: "x@example.org" }),
      "contact",
    ],
    [approvedCall(deleteContact, { ...contact, id: 999 }), "contact"],
    [
      approvedCall(deleteMailbox, { ...mailbox, email_now: "x@example.com" }),
      "mailbox",
    ],
    [approvedCall(deleteMailbox, { ...mailbox, aliases_now: 0 }), "mailbox"],
    [
      approvedCall(deleteMailbox, {
        ...mailbox,
        transfer_aliases_to: { email_now: "x@example.com", id: 1 },
      }),
      "mailbox",
    ],
  ];
  const ended = await Promise.all(
    wrong.map(async ([effect, what]) => ({ result: await run(effect), what }))
  );
  for (const { result, what } of ended) {
    assert.ok(result._tag === "Failure");
    const said = JSON.stringify(result.failure);
    assert.match(said, /"_tag":"NotWhatWasApproved"/u);
    assert.ok(said.includes(`"what":"${what}"`), said);
    // A failure ends up in traces: it never holds an address.
    assert.doesNotMatch(said, /@/u);
  }
  assert.ok(sent.every(({ method }) => method === "GET"));
});

test("an approved deletion reads what it is about, then sends one deletion", async () => {
  const { alias, run, sent } = withContacts();
  const { alias: one, contact, mailbox } = deletions(alias.id);
  success(await run(approvedCall(deleteContact, contact)));
  success(await run(approvedCall(deleteMailbox, mailbox)));
  success(await run(approvedCall(deleteAlias, one)));
  assert.deepEqual(
    sent.map(({ method, path }) => `${method} ${path}`),
    [
      `GET /api/aliases/${alias.id}`,
      `GET /api/aliases/${alias.id}/contacts`,
      `GET /api/aliases/${alias.id}/contacts`,
      "DELETE /api/contacts/520",
      "GET /api/v2/mailboxes",
      "DELETE /api/mailboxes/2",
      `GET /api/aliases/${alias.id}`,
      `DELETE /api/aliases/${alias.id}`,
    ]
  );
});

test("the person deciding reads what goes, by its address, and what goes with it", async () => {
  const { run } = standIn();
  const { alias, contact, mailbox } = deletions(7);
  const lines = [
    await run(call(describeDeleteAlias, { arguments: alias })),
    await run(call(describeDeleteContact, { arguments: contact })),
    await run(call(describeDeleteMailbox, { arguments: mailbox })),
    await run(
      call(describeDeleteMailbox, {
        arguments: {
          ...mailbox,
          aliases_now: 12,
          transfer_aliases_to: { email_now: "me@example.com", id: 1 },
        },
      })
    ),
    await run(call(describeDeleteAccount, { arguments: { account: "work" } })),
  ];
  assert.deepEqual(
    lines.map((line) => success(line).summary),
    [
      'Delete the SimpleLogin alias "shop@example.net", maybe at once, on your own domain always. Mail to it bounces, nobody else ever gets it. As default account (7)',
      'Remove the contact "someone20@example.org" from the SimpleLogin alias "shop@example.net": the address you write to them through stops working for good. As default account (520)',
      'Delete the SimpleLogin mailbox "other@example.com" for good. Its one alias goes too unless it has another mailbox, maybe at once, on your own domain always. As default account (2)',
      'Delete the SimpleLogin mailbox "other@example.com" for good. Its 12 aliases forward to "me@example.com" instead. As default account (2)',
      "Delete SimpleLogin account work and every alias in it for good",
    ]
  );
});

const lineOf =
  <I>(
    describe: FunctionSpec<
      { readonly arguments: I },
      { readonly summary: string },
      never
    >
  ) =>
  async (input: I) =>
    success(await standIn().run(call(describe, { arguments: input }))).summary;

/** An address as long as mail allows one before its host's own dots, ending as said. */
const long = (end: string) =>
  `${"first.last+a.long.tag".repeat(3).slice(0, 60)}@mail.of.a.long.${end}`;
const account = "a".repeat(32);

test("every field a deletion takes changes its line, beside long addresses too", async () => {
  const { alias, contact, mailbox } = deletions(7);
  assert.deepEqual(
    [
      ...(await unshownFields({
        contract: deleteAlias,
        crowd: { account, email_now: long("example.com") },
        held: { id: "email_now, which has to be that alias's address" },
        lineOf: lineOf(describeDeleteAlias),
        plain: alias,
        samples: [
          { account: "work" },
          { email_now: "shop@example.org" },
          { email_now: "home@example.net", id: 8 },
        ],
      })),
      ...(await unshownFields({
        contract: deleteContact,
        crowd: { alias_now: long("example.net") },
        held: {
          alias_id: "alias_now, which has to be that alias's address",
          id: "contact_now, which has to be that contact's address",
        },
        lineOf: lineOf(describeDeleteContact),
        plain: contact,
        samples: [
          { account: "work" },
          { alias_now: "shop@example.org" },
          { contact_now: "someone20@example.net" },
          { contact_now: "else@example.org", id: 521 },
        ],
      })),
      ...(await unshownFields({
        contract: deleteMailbox,
        crowd: { email_now: long("example.com") },
        held: {
          id: "email_now, which has to be that mailbox's address",
          "transfer_aliases_to.id":
            "transfer_aliases_to.email_now, which has to be that mailbox's address",
        },
        lineOf: lineOf(describeDeleteMailbox),
        plain: mailbox,
        samples: [
          { account: "work" },
          { aliases_now: 0 },
          { aliases_now: 12 },
          { email_now: "other@example.org" },
          { email_now: "third@example.com", id: 3 },
          { transfer_aliases_to: { email_now: "me@example.com", id: 1 } },
          { transfer_aliases_to: { email_now: "me@example.org", id: 1 } },
          {
            aliases_now: 12,
            transfer_aliases_to: { email_now: "me@example.com", id: 1 },
          },
        ],
      })),
    ],
    []
  );
});

test("an address is never cut: two that differ at their end read differently, and one with no room is refused", async () => {
  const aliasLine = lineOf(describeDeleteAlias);
  const [one, other] = await Promise.all(
    ["example.com", "example.org"].map(
      async (end) => await aliasLine({ account, email_now: long(end), id: 7 })
    )
  );
  assert.ok((one ?? "").includes(`"${long("example.com")}"`), one);
  assert.ok((other ?? "").includes(`"${long("example.org")}"`), other);
  const far = {
    account,
    alias_id: 7,
    alias_now: long("example.net"),
    contact_now: `bounces+${"x".repeat(90)}@mail.example.org`,
    id: 520,
  };
  assert.equal(
    await lineOf(describeDeleteContact)(far),
    `${REFUSED}it is too much to show you whole`
  );
  assert.ok(!Schema.is(deleteContact.input)({ ...far }));
  const { alias, run, sent } = withContacts();
  const refused = await run(
    call(deleteContact, { ...far, alias_id: alias.id }, fromSession)
  );
  // For what it says, not for want of an approval, so no yes lets it through.
  assert.ok(refused._tag === "Failure");
  assert.notEqual(refused.failure._tag, "NeedsPersonApproval");
  assert.deepEqual(sent, []);
});
