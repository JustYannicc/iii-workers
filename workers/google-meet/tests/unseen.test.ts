// Every value in the lines a person approves is written out whole.
import assert from "node:assert/strict";

import { saidRaw } from "person-approval/testing";
import { test } from "vitest";

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "google-meet::members::batch-update": [
        {
          account: "work",
          meeting_code_now: "abc-mnop-xyz",
          members: [
            {
              email_now: "bo@example.com",
              member_id: "m2",
              role: "COHOST",
              role_now: null,
            },
          ],
          space_id: "s1",
        },
      ],
      "google-meet::members::create": [
        {
          account: "work",
          email: "di@example.com",
          meeting_code_now: "abc-mnop-xyz",
          role: "COHOST",
          space_id: "s1",
        },
      ],
      "google-meet::members::delete": [
        {
          account: "work",
          email_now: "cy@example.com",
          meeting_code_now: "abc-mnop-xyz",
          member_id: "m2",
          role_now: "COHOST",
          space_id: "s1",
        },
      ],
      "google-meet::members::update": [
        {
          account: "work",
          email_now: "cy@example.com",
          meeting_code_now: "abc-mnop-xyz",
          member_id: "m2",
          role: "ROLE_UNSPECIFIED",
          role_now: "COHOST",
          space_id: "s1",
        },
      ],
      "google-meet::spaces::end-conference": [
        {
          conference_id: "c1",
          meeting_code_now: "abc-mnop-xyz",
          space_id: "s1",
          started_now: "2026-12-07T10:00:00Z",
        },
      ],
      "google-meet::spaces::update": [
        {
          account: "work",
          config: {
            auto_smart_notes: "ON",
          },
          config_now: {
            auto_smart_notes: "OFF",
          },
          meeting_code_now: "abc-mnop-xyz",
          space_id: "s1",
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
