// The lines a person reads when approving, against what the gate shows of one: 256 characters. A
// long text is shortened where it can be seen, and never pushes out what the call does, whom it
// reaches, whose account it is or which thing it names.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import {
  describeCopyCard,
  describeInvite,
  describeMoveBoard,
  describeSetBoardVisibility,
  describeUpdateCheckItemTelling,
} from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { NOTHING, standIn } from "./fixtures.ts";

/** Where the gate cuts a line. */
const SHOWN = 256;

const TEXTS = [
  ["long words", "Road trip ".repeat(25)],
  ["control characters", "\u0001".repeat(250)],
  ["one letter under many accents", `a${"\u0301".repeat(249)}`],
  ["quotes", '". As account "other" '.repeat(11)],
  ["characters that turn the line round", "\u202E".repeat(250)],
] as const;

const isShown = (line: string) => {
  assert.ok(line.length <= SHOWN, `${line.length}: ${line}`);
  // Only the id, which says nothing to a person, may be left out.
  assert.match(line, /\. As account "a{24}"(?: \([\w-]+\))?$/u);
  assert.doesNotMatch(line, /[\p{Cc}\u202E]/u);
};

for (const one of changes) {
  for (const [kind, long] of TEXTS) {
    test(`${one.id} fits what the gate shows, whatever the texts: ${kind}`, async () => {
      isShown(await one.longest(long));
    });
  }
}

/** A call's line, with everything it can say in it. */
const lineOf = async <I>(
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I
) => {
  const result = await standIn(NOTHING).run(
    call(describe, { arguments: input })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success.summary;
};

for (const [kind, long] of TEXTS) {
  const card = {
    account: "a".repeat(24),
    board_name: long,
    card_id: "5abbe4b7ddc1b351ef961420",
    card_name: long,
  };
  const board = {
    account: card.account,
    board_id: "5abbe4b7ddc1b351ef961414",
    board_name: long,
  };

  test(`the fullest lines fit too: ${kind}`, async () => {
    isShown(
      await lineOf(describeUpdateCheckItemTelling, {
        ...card,
        due: "2026-12-24T17:00:00.000+01:00",
        id: "5dc9b509f02f4314edc4303a",
        name: long,
        name_now: long,
        username: "e".repeat(100),
        username_now: "f".repeat(100),
      })
    );
    isShown(
      await lineOf(describeInvite, {
        ...board,
        email: `${"e".repeat(60)}@example.com`,
        role: "admin",
      })
    );
    isShown(
      await lineOf(describeSetBoardVisibility, {
        ...board,
        visibility: "private",
        visibility_now: "public",
        workspace_name: long,
      })
    );
    isShown(
      await lineOf(describeMoveBoard, {
        ...board,
        visibility_now: "public",
        workspace_id: "5abbe4b7ddc1b351ef961419",
        workspace_name: long,
      })
    );
  });

  for (const [keep, takes] of [
    [undefined, "with its comments, attachments, members"],
    [
      ["attachments", "checklists", "comments", "customFields"],
      "with its comments, attachments",
    ],
    [["due", "labels", "members", "start", "stickers"], "with its members"],
    [["due", "labels"], "without comments, attachments or members"],
  ] as const) {
    test(`a copy says what it takes along, to a public board: ${takes}, ${kind}`, async () => {
      const line = await lineOf(describeCopyCard, {
        ...card,
        ...(keep === undefined ? { pos: "top" as const } : { keep }),
        name: long,
        to_another_board: true,
        to_board_name: long,
        to_list_id: "5abbe4b7ddc1b351ef961415",
        to_list_name: long,
        to_public_board: true,
        to_workspace_board: false,
      });
      isShown(line);
      assert.ok(
        line.includes(`, ${takes}: ANYONE on the internet can then see it.`),
        line
      );
    });
  }
}
