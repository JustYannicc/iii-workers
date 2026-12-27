// A name in the line a person approves: two that differ only in what nobody sees read differently.
import assert from "node:assert/strict";

import { lineSaid, saidRaw, sameToThePerson } from "person-approval/testing";
import { test } from "vitest";

import { describePlayJobLive } from "../src/describing.ts";

const lineOf = (name: string) =>
  lineSaid(describePlayJobLive, {
    job_id: 5,
    name,
    project: "team/other",
    ref: "main",
  });

test("two names of a job that differ in one character read differently", async () => {
  assert.deepEqual(await sameToThePerson(lineOf), []);
});

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "gitlab::token::create": [
        {
          expires_at: "2027-01-31",
          name: "Reads",
          project: "team/engine",
          scopes: ["read_api"],
          secret: "secret://CI_READ_TOKEN",
        },
      ],
      "gitlab::api": [
        {
          body: {
            name: "On call",
          },
          method: "POST",
          path: "/api/v4/projects/team%2Fengine/labels",
        },
        {
          body: {
            title: "Notes",
            content: "x",
          },
          method: "POST",
          path: "/api/v4/projects/team%2Fengine/wikis",
        },
      ],
      "gitlab::branch::change-protection": [
        {
          allow_force_push: false,
          allow_force_push_now: false,
          covers_default: false,
          merge: "developers",
          merge_now: "maintainers",
          name: "next/*",
          other_rules: [],
          project: "team/engine",
          push: "maintainers",
          push_now: "nobody",
        },
      ],
      "gitlab::member::update": [
        {
          account: "work",
          expires_at: null,
          expires_at_now: null,
          name_now: "Ada",
          project: "team/engine",
          role: "reporter",
          role_now: "guest",
          user_id: 7,
          username: "ada",
        },
      ],
      "gitlab::mr::merge-any": [
        {
          checks: "passed",
          iid: 12,
          into: "main",
          project: "team/engine",
          remove_source_branch: true,
          squash: true,
          title_now: "Start faster",
        },
      ],
      "gitlab::project::change-features": [
        {
          account: "work",
          changes: [
            {
              feature: "wiki",
              now: "disabled",
              to: "enabled",
            },
          ],
          project: "team/engine",
          visibility_now: "public",
        },
      ],
      "gitlab::repo::commit-any": [
        {
          actions: [
            {
              action: "update",
              content: "x",
              file_path: "src/start.ts",
            },
          ],
          branch: "next",
          message: "Start faster",
          project: "team/engine",
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
