// A name in the line a person approves: two that differ only in what nobody sees read differently.
import assert from "node:assert/strict";

import { lineSaid, saidRaw, sameToThePerson } from "person-approval/testing";
import { test } from "vitest";

import { describeDeleteOAuthClientLive } from "../src/describing.ts";

const lineOf = (name_now: string) =>
  lineSaid(describeDeleteOAuthClientLive, {
    id: 9,
    identifier_now: "agents",
    made_by_now: "di@example.com",
    name_now,
  });

test("two names of an OAuth client that differ in one character read differently", async () => {
  assert.deepEqual(await sameToThePerson(lineOf), []);
});

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "zendesk::me::password::change": [
        {
          password: "secret://NEXT",
        },
      ],
      "zendesk::oauth-clients::create": [
        {
          identifier: "wall",
          name: "Wall",
          redirect_uris: ["https://example.com/in"],
          store_as: "WALL",
        },
      ],
      "zendesk::api::write": [
        {
          fields: {
            body: "It is on its way",
            subject: "Part",
            to: ["di@example.com"],
          },
          method: "POST",
          now: {
            requester: "ada@example.com",
            ticket: "Printer jam",
          },
          path: "/api/v2/tickets/7/side_conversations",
        },
      ],
      "zendesk::macros::apply": [
        {
          changes: ['status "open"'],
          comment: {
            files: [
              {
                id: 100,
                name: "manual.pdf",
              },
            ],
            formatted: true,
            public: true,
            text: "<p>Thanks!</p>",
            uploads: ["macro-file"],
          },
          id: 3,
          left_out: [],
          macro_name: "Thank",
          requester_now: "ada@example.com",
          subject_now: "Printer jam",
          ticket_id: 7,
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
