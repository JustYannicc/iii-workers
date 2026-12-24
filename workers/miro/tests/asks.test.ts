// What is put on a board: only on the person's approval of exactly that call, and only on the
// board they read.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Schema } from "effect";
import { call, serve } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn, unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  createStickyNote,
  createText,
  describeStickyNote,
  describeText,
  NotAsApproved,
} from "../src/contracts.ts";
import {
  createStickyNoteLive,
  createTextLive,
  describeStickyNoteLive,
  describeTextLive,
} from "../src/functions.ts";

const gate = new GateStandIn();
const functions = serve(
  createStickyNoteLive,
  describeStickyNoteLive,
  createTextLive,
  describeTextLive,
  gate.consume
);
const BOARD = "uXjVOD6Lu8c=";
const PATH = "/v2/boards/uXjVOD6Lu8c%3D";

/** The frames on the board, by id: one has a title. */
const FRAMES = new Map([
  ["100", { title: "Ideas" }],
  ["101", {}],
]);

const answer = (sent: Sent) => {
  const frame = /\/items\/(?<id>\d+)$/u.exec(wentTo(sent))?.groups?.id;
  if (frame !== undefined) {
    return {
      body: { data: FRAMES.get(frame), id: frame, type: "frame" },
      status: 200,
    };
  }
  return {
    body:
      sent.method === "GET"
        ? { description: "", id: BOARD, name: "Retro", type: "board" }
        : {
            data: { content: "<p>a &lt;b&gt;</p>" },
            id: "200",
            type: "sticky_note",
          },
    status: 200,
  };
};

/** A call an agent makes, which the person approved unless said otherwise. */
const asked = async <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  allowed = true
) => {
  const { run, sent } = withConnect(functions, answer, {
    caller: { worker: "harness" },
  });
  if (allowed) {
    gate.allow(spec, input, "s_1");
  }
  const result = await run(
    call(spec, input, { metadata: { __harness_session: "s_1" } })
  );
  return { result, sent };
};

const lineOf = async <I>(
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I
) => {
  const { run } = withConnect(functions, answer);
  const result = await run(call(describe, { arguments: input }));
  assert.ok(result._tag === "Success");
  assert.ok(result.success.summary.length <= 256, result.success.summary);
  return result.success.summary;
};

interface Shown<I> {
  readonly crowd?: Partial<I>;
  readonly held?: Readonly<Record<string, string>>;
  readonly plain: I;
  readonly samples: readonly Partial<I>[];
}

/** Every field is in the line, each change of one on its own changes it, and `crowd` hides none. */
const showsEach = async <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: Parameters<typeof lineOf<I>>[0],
  { crowd = {}, held = {}, plain, samples }: Shown<I>
) => {
  assert.deepEqual(
    await unshownFields({
      contract,
      crowd,
      held,
      lineOf: async (input) => await lineOf(describe, input),
      plain,
      samples,
    }),
    []
  );
};

const note = {
  account: "work",
  board_id: BOARD,
  board_name: "Retro",
  color: "light_yellow" as const,
  content: "a <b>",
  frame_id: "100",
  frame_title: "Ideas",
  x: 5,
};
const { color: _color, ...text } = note;
const { frame_title: _title, ...bare } = text;
const untitled = (frame_id: string) => ({ ...bare, frame_id });

test("an approved note is written as plain text, coloured, and placed in its frame", async () => {
  const { result, sent } = await asked(createStickyNote, note);
  assert.deepEqual(sent.map(wentTo), [
    `GET ${PATH}`,
    `GET ${PATH}/items/100`,
    `POST ${PATH}/sticky_notes`,
  ]);
  assert.deepEqual(sent[2]?.body, {
    data: { content: "<p>a &lt;b&gt;</p>" },
    parent: { id: "100" },
    position: { x: 5, y: 0 },
    style: { fillColor: "light_yellow" },
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.text, "a <b>");
  const written = await asked(createText, text);
  assert.deepEqual(written.sent.map(wentTo), [
    `GET ${PATH}`,
    `GET ${PATH}/items/100`,
    `POST ${PATH}/texts`,
  ]);
});

test("without the approval nothing is sent, and a board or a frame called otherwise is left alone", async () => {
  const refused = await Promise.all([
    asked(createStickyNote, note, false),
    asked(createText, text, false),
  ]);
  for (const { result, sent } of refused) {
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "NeedsPersonApproval");
    assert.deepEqual(sent, []);
  }
  const elsewhere = await Promise.all([
    asked(createStickyNote, { ...note, board_name: "Plans" }),
    asked(createText, { ...text, board_name: "Plans" }),
    asked(createText, { ...text, frame_title: "Done" }),
    asked(createText, { ...text, frame_id: "101" }),
    asked(createText, untitled("100")),
  ]);
  for (const { result, sent } of elsewhere) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotAsApproved
    );
    assert.ok(sent.every(({ method }) => method === "GET"));
  }
});

test("the line has the words, the board and every field", async () => {
  assert.equal(
    await lineOf(describeStickyNote, note),
    'Put a light_yellow sticky note saying "a <b>" on the Miro board "Retro" at 5, 0 in the frame "Ideas" ("100"). Everyone on the board sees it. As account "work" ("uXjVOD6Lu8c=")'
  );
  const others = [
    { account: "home" },
    { board_name: "Plans" },
    { content: "b" },
    { frame_id: "101" },
    { frame_title: "Done" },
    { x: 6 },
    { y: 7 },
  ];
  const crowd = { content: "word ".repeat(200) };
  const held = { board_id: "the board's name, which has to be this board's" };
  await showsEach(createStickyNote, describeStickyNote, {
    crowd,
    held,
    plain: note,
    samples: [...others, { color: "red" }],
  });
  await showsEach(createText, describeText, {
    crowd,
    held,
    plain: text,
    samples: others,
  });
  assert.match(
    await lineOf(describeText, untitled("101")),
    / in the frame "101", which has no title\. /u
  );
  const { frame_id: _frame, ...lost } = text;
  assert.match(
    await lineOf(describeText, lost),
    /^This will be refused: .*without the frame_id/u
  );
  const written = await asked(createText, untitled("101"));
  assert.ok(written.result._tag === "Success");
  assert.match(
    await lineOf(describeText, { ...text, content: "word ".repeat(200) }),
    /…" \(1,000 characters\) on the Miro board "Retro"/u
  );
});

test("a field it does not take is refused by its name, before anyone is asked", async () => {
  const { run, sent } = withConnect(functions, answer);
  const loose = defineFunction({ ...createText, input: Schema.Unknown });
  const result = await run(call(loose, { ...text, colour: "red" }));
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /takes no field colour/u);
  assert.deepEqual(sent, []);
});
