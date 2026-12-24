// The lines a person reads when approving, against what the gate shows of one: 256 characters. A
// long text is shortened where it can be seen, and never pushes out what the call does, whom it
// reaches, whose account it is or which thing it names.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { unmarkedAddresses } from "person-approval/testing";
import { test } from "vitest";

import {
  archiveSharedBoard,
  createAttachment,
  createComment,
  describeArchiveSharedBoard,
  describeCopyCard,
  describeCreateAttachment,
  describeCreateComment,
  describeInvite,
  describeMoveBoard,
  describeRemoveBoardMember,
  describeSetBoardVisibility,
  describeSetCardMembers,
  describeUpdateCheckItemTelling,
  describeUpdateComment,
  invite,
  setCardMembers,
} from "../src/contracts.ts";
import { changes } from "./changes.ts";
import { fromSession, NOTHING, standIn } from "./fixtures.ts";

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
  assert.match(line, /\. As account "a{32}"(?: \([\w-]+\))?$/u);
  assert.doesNotMatch(line, /[\p{Cc}\u202E]/u);
};

for (const one of changes) {
  for (const [kind, long] of TEXTS) {
    test(`${one.id} fits what the gate shows, whatever the texts: ${kind}`, async () => {
      const line = await one.longest(long);
      if (one.id === archiveSharedBoard.id) {
        // It shows the name whole, or is refused.
        assert.equal(line, "Too long a name to show: this will be refused");
      } else {
        isShown(line);
      }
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
    account: "a".repeat(32),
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
        username: "maximilianehohenstein",
        username_now: "bentleycook123456789",
      })
    );
    isShown(
      await lineOf(describeInvite, {
        ...board,
        email: "firstname.lastname-hohenstein@example.com",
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
    [undefined, "with comments, files, people"],
    [
      ["attachments", "checklists", "comments", "customFields"],
      "with comments, files",
    ],
    [["due", "labels", "members", "start", "stickers"], "with people"],
    [["due", "labels"], "without comments, files, people"],
  ] as const) {
    for (const [seen, seers] of [
      [[true, false], "ANYONE on the internet"],
      [[false, true], "everyone in its Workspace"],
      [[false, false], "its members (and paid Workspace admins)"],
    ] as const) {
      test(`a copy says what it takes along and that ${seers} can see it: ${takes}, ${kind}`, async () => {
        const copy = {
          ...card,
          name: long,
          pos: "top" as const,
          to_another_board: true,
          to_board_name: long,
          to_list_id: "5abbe4b7ddc1b351ef961415",
          to_list_name: long,
          to_public_board: seen[0],
          to_workspace_board: seen[1],
        };
        const line = await lineOf(
          describeCopyCard,
          keep === undefined ? copy : { ...copy, keep }
        );
        isShown(line);
        assert.ok(line.includes(`, ${takes}: ${seers} see it, `), line);
      });
    }
  }
}

const LONG = "Road trip ".repeat(25);
const board = { board_id: "5abbe4b7ddc1b351ef961414", board_name: LONG };
const card = {
  board_name: LONG,
  card_id: "5abbe4b7ddc1b351ef961420",
  card_name: LONG,
};

const ADDRESSES = [
  "firstname.lastname@example.com",
  "firstname.lastname@example.org",
] as const;

test("an address is whole in the line, so two that differ in their end differ there", async () => {
  const [one, other] = await Promise.all(
    ADDRESSES.map(
      async (email) =>
        await lineOf(describeInvite, { ...board, email, role: "admin" })
    )
  );
  assert.match(one ?? "", /"firstname\.lastname@example\.com"/u);
  assert.match(other ?? "", /"firstname\.lastname@example\.org"/u);
  assert.notEqual(one, other);
});

const fieldsIn = Schema.decodeUnknownSync(
  Schema.Struct({ properties: Schema.Record(Schema.String, Schema.Json) })
);

test("every field of archiving a shared board changes its line", async () => {
  const input = {
    account: "work",
    board_id: "dQHqCohZ",
    board_name: "Roadmap",
    visibility_now: "private",
  } as const;
  const { properties } = fieldsIn(
    Schema.toJsonSchemaDocument(archiveSharedBoard.input).schema
  );
  assert.deepEqual(Object.keys(input), Object.keys(properties).toSorted());
  const line = await lineOf(describeArchiveSharedBoard, input);
  const others = await Promise.all(
    Object.keys(input).map(
      async (field) =>
        await lineOf(describeArchiveSharedBoard, {
          ...input,
          [field]: field === "visibility_now" ? "public" : "other",
        })
    )
  );
  assert.equal(new Set([line, ...others]).size, others.length + 1);
});

/** A board whose name is that long, and differs from last year's at its end. */
const named = (length: number) => ({
  account: "a".repeat(32),
  board_id: "5abbe4b7ddc1b351ef961414",
  board_name: `${"Roadmap ".repeat(20).slice(0, length - 4)}2027`,
});

for (const [visibility_now, seers] of [
  ["private", "its members (and paid Workspace admins)"],
  ["org", "everyone in its Workspace"],
  ["public", "ANYONE on the internet"],
] as const) {
  test(`archiving a board says who loses it, and its name whole or not at all: ${visibility_now}`, async () => {
    const takes = Schema.is(archiveSharedBoard.input);
    const longest = Array.from({ length: 150 }, (_, at) => 150 - at).find(
      (length) => takes({ ...named(length), visibility_now })
    );
    assert.ok(longest !== undefined && longest >= 60, String(longest));
    const line = await lineOf(describeArchiveSharedBoard, {
      ...named(longest),
      visibility_now,
    });
    assert.ok(line.length <= 256, line);
    assert.ok(
      line.startsWith(
        `Archive the Trello board "${named(longest).board_name}" for ${seers}: hidden, `
      ),
      line
    );
    assert.equal(
      await lineOf(describeArchiveSharedBoard, {
        ...named(longest + 1),
        visibility_now,
      }),
      "Too long a name to show: this will be refused"
    );
  });
}

const NAME = "maximiliane_von_hohenstein_1906";

for (const [what, line] of [
  [
    "taken off a board",
    async () =>
      await lineOf(describeRemoveBoardMember, { ...board, username: NAME }),
  ],
  [
    "invited by username",
    async () => await lineOf(describeInvite, { ...board, username: NAME }),
  ],
  [
    "put on a card",
    async () =>
      await lineOf(describeSetCardMembers, {
        ...card,
        taken_off: ["ada"],
        usernames: [NAME, "bentleycook"],
      }),
  ],
  [
    "taken off a card",
    async () =>
      await lineOf(describeSetCardMembers, {
        ...card,
        taken_off: [NAME],
        usernames: [],
      }),
  ],
  [
    "given an item",
    async () =>
      await lineOf(describeUpdateCheckItemTelling, {
        ...card,
        id: "5dc9b509f02f4314edc4303a",
        name_now: LONG,
        username: NAME,
        username_now: null,
      }),
  ],
] as const) {
  test(`someone ${what} is named whole`, async () => {
    const said = await line();
    assert.ok(said.includes(`"${NAME}"`), said);
    assert.ok(said.length <= SHOWN, said);
  });
}

for (const [what, line] of [
  [
    "a comment",
    async () =>
      await lineOf(describeCreateComment, {
        ...card,
        text: `${LONG} 日@${NAME} and ＠ada, not bo@example.com`,
        to_public_board: false,
        to_workspace_board: false,
      }),
  ],
  [
    "a reworded comment",
    async () =>
      await lineOf(describeUpdateComment, {
        ...card,
        author: LONG,
        id: "5e669f1f8b9d5e2a4c4d1f10",
        starts_with: "Fine",
        text: `${LONG} 日@${NAME} and ＠ada, not bo@example.com`,
      }),
  ],
  [
    "an item",
    async () =>
      await lineOf(describeUpdateCheckItemTelling, {
        ...card,
        id: "5dc9b509f02f4314edc4303a",
        name: `${LONG} 日@${NAME} and ＠ada, not bo@example.com`,
        name_now: "Fine",
      }),
  ],
] as const) {
  test(`whoever ${what} mentions far into a long text is named whole`, async () => {
    const said = await line();
    assert.ok(
      said.includes(`@${NAME} and @ada`) ||
        said.includes(`@${NAME}, @ada and `),
      said
    );
    assert.doesNotMatch(said, /@example/u);
    assert.ok(said.length <= SHOWN, said);
  });
}

for (const [given, told] of [
  [{ due: "2026-12-24T17:00:00Z" }, "Whoever has it is told"],
  [{ due: null }, "Whoever has it may be told"],
  [
    { due: null, username: null, username_now: "ada" },
    "Whoever had it may be told",
  ],
  [{ username: "ada", username_now: null }, "Whoever gets it is told"],
  [
    { username: "ada", username_now: "ben" },
    "Whoever gets it is told, whoever had it may be told",
  ],
  [{ name: "Ask @ada" }, "@ada is told"],
  [
    { due: "2026-12-24T17:00:00Z", name: "Ask @ada" },
    "@ada and whoever has it are told",
  ],
  [
    { due: null, name: "Ask @board" },
    "Everyone on the board is told, whoever has it may be told",
  ],
] as const) {
  test(`the line of an item says whom Trello tells: ${told}`, async () => {
    const said = await lineOf(describeUpdateCheckItemTelling, {
      board_name: "Roadmap",
      card_id: "AbCd1234",
      card_name: "Report",
      id: "5dc9b509f02f4314edc4303a",
      name_now: "Ask",
      ...given,
    });
    assert.ok(said.includes(`. ${told}. As default account`), said);
  });
}

for (const [role, may] of [
  ["admin", "an ADMIN, who can do anything on it"],
  ["normal", "a member, who may change cards and members"],
  ["observer", "an observer, who looks and may comment"],
] as const) {
  test(`an invitation says what somebody may do: ${role}`, async () => {
    const roadmap = { board_id: "dQHqCohZ", board_name: "Roadmap" };
    const [byName, byMail] = [
      await lineOf(describeInvite, { ...roadmap, role, username: "ada" }),
      await lineOf(describeInvite, {
        ...roadmap,
        email: "a@example.com",
        role,
      }),
    ];
    assert.ok(byName.includes(` as ${may}. They are told and see it all. `));
    assert.ok(
      byMail.includes(` as ${may}. `) && /may cost money/u.test(byMail)
    );
  });
}

for (const [taken_off, usernames, told] of [
  [["ada"], [], "Whoever comes off may be told"],
  [[], ["ada"], "Whoever is new on it is told"],
  [["ada"], ["ben"], "Whoever is new on it is told, whoever comes off may be"],
] as const) {
  test(`the members of a card: ${told}`, async () => {
    const said = await lineOf(describeSetCardMembers, {
      board_name: "Roadmap",
      card_id: "AbCd1234",
      card_name: "Report",
      taken_off,
      usernames,
    });
    assert.ok(said.includes(`. ${told}. As default account`), said);
  });
}

for (const [text, told] of [
  ["ok", "Watchers of the card, list or board are told"],
  [
    "@board look",
    "Everyone on the board and watchers of the card, list or board are told",
  ],
  [
    "@card and @ada",
    "Everyone on the card, @ada and watchers of the card, list or board are told (the named if they can see the board)",
  ],
] as const) {
  test(`a comment says whom Trello tells: ${text}`, async () => {
    const said = await lineOf(describeCreateComment, {
      board_name: "Roadmap",
      card_id: "AbCd1234",
      card_name: "Report",
      text,
      to_public_board: true,
      to_workspace_board: false,
    });
    assert.ok(said.includes(`can read it. ${told}. As default`), said);
  });
}

test("the line of an item reworded without a mention names nobody who is told", async () => {
  const said = await lineOf(describeUpdateCheckItemTelling, {
    board_name: "Roadmap",
    card_id: "AbCd1234",
    card_name: "Report",
    id: "5dc9",
    name: "Ask again",
    name_now: "Ask",
  });
  assert.equal(
    said,
    'Trello check item "Ask", card "Report", board "Roadmap": reword it to "Ask again". As default account (5dc9)'
  );
});

test("an invitation whose address the line has no room for is refused, and its line says so", async () => {
  const { run, sent } = standIn(NOTHING);
  const input = {
    ...board,
    email: `${"e".repeat(150)}@example.com`,
  };
  const asked = await run(call(invite, input, fromSession));
  const said = await run(call(describeInvite, { arguments: input }));
  assert.equal(asked._tag, "Failure");
  assert.ok(said._tag === "Success", JSON.stringify(said));
  assert.equal(
    said.success.summary,
    "Too long an address to show: this will be refused"
  );
  assert.deepEqual(sent, []);
});

test("too many people for one line are refused, and the line says so", async () => {
  const { run, sent } = standIn(NOTHING);
  const many = Array.from({ length: 12 }, (_, at) => `bentleycook${at}`);
  const members = { ...card, taken_off: [], usernames: many };
  const comment = {
    ...card,
    text: many.map((username) => `@${username}`).join(" "),
    to_public_board: false,
    to_workspace_board: false,
  };
  const refused = [
    await run(call(setCardMembers, members, fromSession)),
    await run(call(createComment, comment, fromSession)),
  ];
  assert.deepEqual(
    refused.map(({ _tag }) => _tag),
    ["Failure", "Failure"]
  );
  assert.deepEqual(sent, []);
  const says =
    "Too many people, or too long a name, to show: this will be refused";
  assert.equal(await lineOf(describeSetCardMembers, members), says);
  assert.equal(await lineOf(describeCreateComment, comment), says);
  // One person is not too many, so the line does not say only that.
  const one = { ...comment, text: `@${"x".repeat(250)}` };
  assert.equal(await lineOf(describeCreateComment, one), says);
});

const ON_CARD = {
  board_name: "House",
  card_id: "5abbe4b7ddc1b351ef961420",
  card_name: "Paint",
  to_public_board: false,
  to_workspace_board: true,
};

test("who is invited, and where a link leads, is said with what is odd about the address", async () => {
  assert.deepEqual(
    await unmarkedAddresses({
      calls: [
        {
          board_id: "5abbe4b7ddc1b351ef961414",
          board_name: "House",
          email: "bo@example.com",
          role: "admin",
        },
      ],
      contract: invite,
      lineOf: async (input) => await lineOf(describeInvite, input),
    }),
    []
  );
  const long = `https://example.com/${"path/".repeat(80)}`;
  assert.deepEqual(
    await unmarkedAddresses({
      calls: ["https://example.com/a", long].map((url) => ({
        ...ON_CARD,
        name: "The colours",
        url,
      })),
      contract: createAttachment,
      lineOf: async (input) => await lineOf(describeCreateAttachment, input),
    }),
    []
  );
});
