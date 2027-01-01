// A name in the line a person approves: two that differ only in what nobody sees read differently.
import assert from "node:assert/strict";

import { saidRaw, sameToThePerson } from "person-approval/testing";
import { test } from "vitest";

import { describeDeleteLabel } from "../src/contracts.ts";
import { lineOf as said } from "./approvals.ts";

const lineOf = async (name: string) =>
  await said(describeDeleteLabel, { id: "Label_7", name });

test("two names of a label that differ in one character read differently", async () => {
  assert.deepEqual(await sameToThePerson(lineOf), []);
});

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "gmail::drafts::send": [
        {
          bcc: [],
          cc: [],
          files: ["a.pdf (12 bytes)"],
          formatted: false,
          from: "Bo <bo@example.com>",
          id: "d1",
          is_answer: false,
          links_shown_as: [],
          links_to: ["example.com"],
          message_id: "m9",
          more_characters: 0,
          other_headers: [],
          other_plain_text: false,
          pictures: 0,
          reply_to: [],
          starts_with: "See you",
          subject: "Friday",
          to: ["ada@example.com"],
        },
      ],
      "gmail::filters::delete-forwarding": [
        {
          add_labels: ["Bills"],
          criteria: {
            exclude_chats: null,
            from: "ada@example.com",
            has_attachment: null,
            negated_query: null,
            query: null,
            size: 9,
            size_comparison: "larger",
            subject: "Invoice",
            to: null,
          },
          forward: "cy@example.com",
          id: "f1",
          remove_labels: [],
        },
      ],
      "gmail::messages::send": [
        {
          account: "work",
          bcc: ["cy@example.com"],
          body: "See you",
          cc: ["dee@example.com"],
          from: "Bo <bo@example.com>",
          reply_to_message_id: "m1",
          subject: "Friday",
          to: ["ada@example.com"],
        },
      ],
      "gmail::settings::accounts::check-mail-from": [
        {
          address: "bo@example.org",
          password: "secret://OTHER_MAILBOX",
          port: 995,
          server: "pop.example.org",
          ssl: true,
          username: "bo",
        },
      ],
      "gmail::settings::pop::update-any": [
        {
          account: "work",
          disposition: "trash",
          now: {
            accessWindow: "allMail",
            disposition: "archive",
          },
        },
      ],
      "gmail::settings::vacation::update": [
        {
          now: {
            enableAutoReply: true,
            responseBodyPlainText: "Back soon",
            responseSubject: "Away",
            restrictToContacts: true,
            restrictToDomain: false,
          },
          restrictToContacts: false,
          restrictToDomain: true,
        },
      ],
      "gmail::watch::start": [
        {
          labels: ["INBOX"],
          topicName: "projects/demo/topics/mail",
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
