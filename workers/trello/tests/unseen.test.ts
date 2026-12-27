// A name in the line a person approves: two that differ only in what nobody sees read differently.
import assert from "node:assert/strict";

import { lineSaid, saidRaw, sameToThePerson } from "person-approval/testing";
import { test } from "vitest";

import { describeDeleteBoardLive } from "../src/board-changes.ts";

const lineOf = (board_name: string) =>
  lineSaid(describeDeleteBoardLive, {
    board_id: "5abbe4b7ddc1b351ef961414",
    board_name,
  });

test("two names of a board that differ in one character read differently", async () => {
  assert.deepEqual(await sameToThePerson(lineOf), []);
});

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "trello::boards::set-visibility": [
        {
          board_id: "5abbe4b7ddc1b351ef961414",
          board_name: "Home",
          visibility: "org",
          visibility_now: "private",
          workspace_name: "Family",
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
