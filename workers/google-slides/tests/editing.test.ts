// The changing functions against the fake of Google Slides, which applies batchUpdate requests to
// a deck in memory and refuses what Google refuses (a field it does not know, deleting text that
// is not there, a stale revision). Each test uses its own account, so its own deck.
import assert from "node:assert/strict";

import { Effect } from "effect";
import type { WideEvent } from "evlog";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  batchUpdate,
  createImage,
  createShape,
  createSlide,
  createTable,
  deleteObject,
  deleteText,
  duplicateObject,
  getPresentation,
  GroupedElement,
  insertText,
  moveSlides,
  ObjectNotFound,
  readPresentation,
  replaceText,
  ServiceRefused,
  styleText,
  transformObject,
  updateNotes,
} from "../src/contracts.ts";
import { google, slides, watched } from "./harness.ts";

const batches = (sent: readonly { path: string; body?: unknown }[]) =>
  sent
    .filter((each) => each.path.endsWith(":batchUpdate"))
    .map((each) => each.body);

const success = <A>(
  result:
    | { _tag: "Success"; success: A }
    | { _tag: "Failure"; failure: unknown }
) => {
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

const isChange = (event: WideEvent) =>
  JSON.stringify(event).includes("insertText");

test("speaker notes are replaced: the old text deleted, the new inserted, at the revision read", async () => {
  const { run, sent } = slides();
  const account = "notes-a";
  const changed = success(
    await run(
      call(updateNotes, {
        account,
        presentation_id: `deck-${account}`,
        slide_id: "p",
        text: "Start with the demo",
      })
    )
  );
  // Only the slides' ids and properties are read, notes pages among them.
  assert.deepEqual(sent[0]?.query, {
    fields: "presentationId,revisionId,slides(objectId,slideProperties)",
  });
  assert.deepEqual(changed, {
    before: { text: "Open with the numbers." },
    notes_object_id: "p:notes_body",
    presentation_id: `deck-${account}`,
    revision_id: "rev2",
  });
  assert.deepEqual(batches(sent), [
    {
      requests: [
        {
          deleteText: { objectId: "p:notes_body", textRange: { type: "ALL" } },
        },
        {
          insertText: {
            insertionIndex: 0,
            objectId: "p:notes_body",
            text: "Start with the demo",
          },
        },
      ],
      writeControl: { requiredRevisionId: "rev1" },
    },
  ]);
  const read = success(
    await run(
      call(readPresentation, { account, presentation_id: `deck-${account}` })
    )
  );
  assert.equal(read.slides[0]?.notes, "Start with the demo");
});

const deletedNotes = (startIndex: number, endIndex: number) => ({
  deleteText: {
    objectId: "p:notes_body",
    textRange: { endIndex, startIndex, type: "FIXED_RANGE" },
  },
});

const insertedNotes = (insertionIndex: number, text: string) => ({
  insertText: { insertionIndex, objectId: "p:notes_body", text },
});

const batchAt = (requiredRevisionId: string, ...requests: object[]) => ({
  requests,
  writeControl: { requiredRevisionId },
});

test("only what differs in the notes is replaced, in whole words, and the same notes send nothing", async () => {
  const { run, sent } = slides();
  const account = "notes-part";
  const update = async (text: string) =>
    success(
      await run(
        call(updateNotes, {
          account,
          presentation_id: `deck-${account}`,
          slide_id: "p",
          text,
        })
      )
    );
  const sentFor = async (text: string) => {
    const from = sent.length;
    const { before } = await update(text);
    return [before.text, batches(sent.slice(from))];
  };
  assert.deepEqual(await sentFor("Open with the number 👩‍🔬."), [
    "Open with the numbers.",
    [batchAt("rev1", deletedNotes(14, 21), insertedNotes(14, "number 👩‍🔬"))],
  ]);
  // An emoji made of several code units goes whole.
  assert.deepEqual(await sentFor("Open with the number 👩‍🚀."), [
    "Open with the number 👩‍🔬.",
    [batchAt("rev2", deletedNotes(21, 26), insertedNotes(21, "👩‍🚀"))],
  ]);
  assert.deepEqual(await sentFor("Open with the number 👩‍🚀. Then pause."), [
    "Open with the number 👩‍🚀.",
    [batchAt("rev3", insertedNotes(27, " Then pause."))],
  ]);
  assert.deepEqual(await sentFor("Open with the number 👩‍🚀."), [
    "Open with the number 👩‍🚀. Then pause.",
    [batchAt("rev4", deletedNotes(27, 39))],
  ]);
  assert.deepEqual(await sentFor("Open with the number 👩‍🚀."), [
    "Open with the number 👩‍🚀.",
    [],
  ]);
  const read = success(
    await run(
      call(readPresentation, { account, presentation_id: `deck-${account}` })
    )
  );
  assert.equal(read.slides[0]?.notes, "Open with the number 👩‍🚀.");
});

test("what differs is counted as Google counts it, and never splits a letter or an emoji", async () => {
  const { run, sent } = slides();
  const account = "notes-edges";
  const presentation_id = `deck-${account}`;
  const update = async (text: string) => {
    const from = sent.length;
    const answer = success(
      await run(
        call(updateNotes, { account, presentation_id, slide_id: "p", text })
      )
    );
    return { answer, sent: sent.slice(from) };
  };
  const steps = [
    // The first word alone, the last sign, the last word alone.
    ["Start with the numbers.", 0, 4, "Start"],
    ["Start with the numbers", 22, 23, ""],
    ["Start with the rest", 15, 22, "rest"],
    // A letter with its accent beside it goes with its word, there and back.
    ["Start with the cafe\u0301", 15, 19, "cafe\u0301"],
    ["Start with the cafe", 15, 20, "cafe"],
    ["Start with the cafe\u{1F331}", 19, 19, "\u{1F331}"],
    // Two emoji with the same first half: each is two of Google's units.
    ["Start with the cafe\u{1F332}", 19, 21, "\u{1F332}"],
    ["\u{1F331} with the cafe\u{1F332}", 0, 5, "\u{1F331}"],
  ] as const;
  for (const [at, [text, from, until, put]] of steps.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- each step starts from the one before
    const step = await update(text);
    assert.deepEqual(
      batches(step.sent),
      [
        batchAt(
          `rev${at + 1}`,
          ...(until > from ? [deletedNotes(from, until)] : []),
          ...(put === "" ? [] : [insertedNotes(from, put)])
        ),
      ],
      text
    );
  }
  // The same text again: Google is only read, and the answer has all it has otherwise.
  const text = "\u{1F331} with the cafe\u{1F332}";
  const same = await update(text);
  assert.deepEqual(
    same.sent.map(({ method }) => method),
    ["GET"]
  );
  assert.deepEqual(same.answer, {
    before: { text },
    notes_object_id: "p:notes_body",
    presentation_id,
    revision_id: `rev${steps.length + 1}`,
  });
  const read = success(
    await run(call(readPresentation, { account, presentation_id }))
  );
  assert.equal(read.slides[0]?.notes, text);
});

test("a separator changed between two halves of a letter takes the word before it along", async () => {
  const { run, sent } = slides();
  const account = "notes-joined";
  const first = "\u092D\u0917\u0935\u0928\u094D";
  const second = "\u0915\u0925\u092E\u094D";
  const update = async (text: string) =>
    success(
      await run(
        call(updateNotes, {
          account,
          presentation_id: `deck-${account}`,
          slide_id: "p",
          text,
        })
      )
    );
  await update(`${first} ${second}`);
  await update(`${first}\n${second}`);
  assert.deepEqual(batches(sent)[1], {
    ...batchAt("rev2", deletedNotes(0, 6), insertedNotes(0, `${first}\n`)),
  });
});

test("lines that end as Windows ends them are the lines Google has", async () => {
  const { run, sent } = slides();
  const account = "notes-lines";
  const update = async (text: string) =>
    success(
      await run(
        call(updateNotes, {
          account,
          presentation_id: `deck-${account}`,
          slide_id: "p",
          text,
        })
      )
    );
  await update("One\nTwo\nThree");
  const same = await update("One\r\nTwo\r\nThree");
  assert.equal(same.revision_id, "rev2");
  await update("One\r\nTwo\r\nFour");
  assert.deepEqual(batches(sent).slice(1), [
    batchAt("rev2", deletedNotes(8, 13), insertedNotes(8, "Four")),
  ]);
});

test("notes that were written are not told as failed when their new shape cannot be read back", async () => {
  let isWritten = false;
  const { run, sent } = slides((request) => {
    if (request.method === "GET" && isWritten) {
      return { body: {}, status: 503 };
    }
    isWritten ||= request.method === "POST";
    return google(request);
  });
  const answer = success(
    await run(
      call(updateNotes, {
        account: "notes-unread",
        presentation_id: "deck-notes-unread",
        slide_id: "slide_two",
        text: "Say hello",
      })
    )
  );
  assert.equal(answer.before.text, "");
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET", "POST", "GET"]
  );
});

test("notes with a slide number Google fills in are replaced whole", async () => {
  const { run, sent } = slides(({ method }) => ({
    body:
      method === "GET"
        ? {
            presentationId: "numbered",
            revisionId: "rev1",
            slides: [
              {
                objectId: "p",
                slideProperties: {
                  notesPage: {
                    notesProperties: { speakerNotesObjectId: "n" },
                    objectId: "np",
                    pageElements: [
                      {
                        objectId: "n",
                        shape: {
                          text: {
                            textElements: [
                              { textRun: { content: "Slide " } },
                              {
                                autoText: {
                                  content: "7",
                                  type: "SLIDE_NUMBER",
                                },
                              },
                              { textRun: { content: ": hello\n" } },
                            ],
                          },
                        },
                      },
                    ],
                  },
                },
              },
            ],
          }
        : {
            presentationId: "numbered",
            replies: [{}, {}],
            writeControl: { requiredRevisionId: "rev2" },
          },
    status: 200,
  }));
  const { before } = success(
    await run(
      call(updateNotes, {
        account: "numbered",
        presentation_id: "numbered",
        slide_id: "p",
        text: "Slide 7: goodbye",
      })
    )
  );
  assert.equal(before.text, "Slide 7: hello");
  assert.deepEqual(batches(sent), [
    {
      requests: [
        { deleteText: { objectId: "n", textRange: { type: "ALL" } } },
        {
          insertText: {
            insertionIndex: 0,
            objectId: "n",
            text: "Slide 7: goodbye",
          },
        },
      ],
      writeControl: { requiredRevisionId: "rev1" },
    },
  ]);
});

test("notes that do not exist yet are only inserted, and clearing empty notes sends nothing", async () => {
  const { run, sent } = slides();
  const account = "notes-b";
  const presentation_id = `deck-${account}`;
  const made = success(
    await run(
      call(updateNotes, {
        account,
        presentation_id,
        slide_id: "slide_two",
        text: "Two",
      })
    )
  );
  // The insert made the notes shape under an id of its own, which is read back.
  assert.equal(made.notes_object_id, "slide_two:notes_made");
  assert.deepEqual(
    sent.map((each) => each.method),
    ["GET", "POST", "GET"]
  );
  assert.deepEqual(batches(sent), [
    {
      requests: [
        {
          insertText: {
            insertionIndex: 0,
            objectId: "slide_two:notes_body",
            text: "Two",
          },
        },
      ],
      writeControl: { requiredRevisionId: "rev1" },
    },
  ]);
  const before = sent.length;
  const cleared = success(
    await run(
      call(updateNotes, {
        account,
        presentation_id,
        slide_id: "slide_two",
        text: "",
      })
    )
  );
  const again = success(
    await run(
      call(updateNotes, {
        account,
        presentation_id,
        slide_id: "slide_two",
        text: "",
      })
    )
  );
  assert.equal(cleared.revision_id, "rev3");
  assert.equal(again.revision_id, "rev3");
  // The first clear deletes; the second only reads.
  assert.equal(batches(sent.slice(before)).length, 1);
});

test("notes of a slide the deck does not have are ObjectNotFound, and nothing is changed", async () => {
  const { run, sent } = slides();
  const result = await run(
    call(updateNotes, {
      account: "notes-c",
      presentation_id: "deck-notes-c",
      slide_id: "nope1",
      text: "x",
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ObjectNotFound
  );
  assert.equal(batches(sent).length, 0);
});

test("a move or scale is sent as an absolute transform worked out from the element, at the revision read", async () => {
  const { run, sent } = slides();
  const account = "move-a";
  const presentation_id = `deck-${account}`;
  success(
    await run(
      call(transformObject, {
        account,
        object_id: "p_title",
        presentation_id,
        x_pt: 100,
      })
    )
  );
  success(
    await run(
      call(transformObject, {
        account,
        mode: "relative",
        object_id: "p_title",
        presentation_id,
        scale_x: 2,
        y_pt: 10,
      })
    )
  );
  assert.deepEqual(batches(sent), [
    {
      requests: [
        {
          updatePageElementTransform: {
            applyMode: "ABSOLUTE",
            objectId: "p_title",
            transform: {
              scaleX: 1,
              scaleY: 1,
              shearX: 0,
              shearY: 0,
              translateX: 100,
              translateY: 40,
              unit: "PT",
            },
          },
        },
      ],
      writeControl: { requiredRevisionId: "rev1" },
    },
    {
      requests: [
        {
          updatePageElementTransform: {
            applyMode: "ABSOLUTE",
            objectId: "p_title",
            transform: {
              scaleX: 2,
              scaleY: 1,
              shearX: 0,
              shearY: 0,
              translateX: 100,
              translateY: 50,
              unit: "PT",
            },
          },
        },
      ],
      writeControl: { requiredRevisionId: "rev2" },
    },
  ]);
  const deck = success(
    await run(call(getPresentation, { account, presentation_id }))
  );
  const title = deck.slides[0]?.elements[0];
  assert.deepEqual(
    [title?.x_pt, title?.y_pt, title?.width_pt],
    [100, 50, 1200]
  );
  const missing = await run(
    call(transformObject, {
      account,
      object_id: "nothing",
      presentation_id,
      x_pt: 1,
    })
  );
  assert.ok(
    missing._tag === "Failure" && missing.failure instanceof ObjectNotFound
  );
});

test("an element inside a group is not moved on its own: GroupedElement, and nothing is sent", async () => {
  // A presentations.get answer with a group, as Google documents it.
  const deck = {
    presentationId: "g1deck",
    revisionId: "r1",
    slides: [
      {
        objectId: "s1",
        pageElements: [
          {
            elementGroup: { children: [{ objectId: "member1" }] },
            objectId: "group1",
          },
        ],
      },
    ],
  };
  const { run, sent } = slides({ body: deck, status: 200 });
  const result = await run(
    call(transformObject, {
      object_id: "member1",
      presentation_id: "g1deck",
      x_pt: 5,
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof GroupedElement
  );
  assert.equal(result.failure.group_id, "group1");
  assert.equal(batches(sent).length, 0);
});

test("a style with no field, or a size with one length, is refused before anything is sent", async () => {
  const { run, sent } = slides();
  const style = await run(
    call(styleText, {
      object_id: "p_title",
      presentation_id: "deck-work",
      style: {},
    })
  );
  const image = await run(
    call(createImage, {
      page_id: "p",
      presentation_id: "deck-work",
      url: "https://example.com/a.png",
      width_pt: 10,
    })
  );
  const table = await run(
    call(createTable, {
      columns: 2,
      height_pt: 10,
      page_id: "p",
      presentation_id: "deck-work",
      rows: 2,
    })
  );
  assert.deepEqual(
    [style._tag, image._tag, table._tag],
    ["Failure", "Failure", "Failure"]
  );
  assert.equal(sent.length, 0);
});

test("a shape is made, filled and styled; its id comes from Google's reply", async () => {
  const { run, sent } = slides();
  const account = "shape-a";
  const presentation_id = `deck-${account}`;
  const box = success(
    await run(
      call(createShape, {
        account,
        height_pt: 50,
        object_id: "box_1",
        page_id: "p",
        presentation_id,
        shape_type: "TEXT_BOX",
        width_pt: 200,
        x_pt: 10,
      })
    )
  );
  assert.equal(box.object_id, "box_1");
  success(
    await run(
      call(insertText, {
        account,
        object_id: "box_1",
        presentation_id,
        text: "Hello world",
      })
    )
  );
  success(
    await run(
      call(styleText, {
        account,
        end_index: 5,
        object_id: "box_1",
        presentation_id,
        style: { bold: true, color: "#FF8000", font_size_pt: 18 },
      })
    )
  );
  const [create, , style] = batches(sent);
  assert.deepEqual(create, {
    requests: [
      {
        createShape: {
          elementProperties: {
            pageObjectId: "p",
            size: {
              height: { magnitude: 50, unit: "PT" },
              width: { magnitude: 200, unit: "PT" },
            },
            transform: {
              scaleX: 1,
              scaleY: 1,
              translateX: 10,
              translateY: 0,
              unit: "PT",
            },
          },
          objectId: "box_1",
          shapeType: "TEXT_BOX",
        },
      },
    ],
  });
  assert.deepEqual(style, {
    requests: [
      {
        updateTextStyle: {
          fields: "bold,fontSize,foregroundColor",
          objectId: "box_1",
          style: {
            bold: true,
            fontSize: { magnitude: 18, unit: "PT" },
            foregroundColor: {
              opaqueColor: { rgbColor: { blue: 0, green: 128 / 255, red: 1 } },
            },
          },
          textRange: { endIndex: 5, startIndex: 0, type: "FIXED_RANGE" },
        },
      },
    ],
  });
});

test("text is deleted all, from an index, or in a range, in a shape or a table cell", async () => {
  const { run, sent } = slides();
  const account = "text-a";
  const presentation_id = `deck-${account}`;
  success(
    await run(
      call(deleteText, {
        account,
        end_index: 4,
        object_id: "p_title",
        presentation_id,
        start_index: 0,
      })
    )
  );
  success(
    await run(
      call(deleteText, {
        account,
        object_id: "p_title",
        presentation_id,
        start_index: 3,
      })
    )
  );
  success(
    await run(
      call(deleteText, {
        account,
        cell: { column: 1, row: 1 },
        object_id: "table_one",
        presentation_id,
      })
    )
  );
  assert.deepEqual(
    batches(sent),
    [
      {
        deleteText: {
          objectId: "p_title",
          textRange: { endIndex: 4, startIndex: 0, type: "FIXED_RANGE" },
        },
      },
      {
        deleteText: {
          objectId: "p_title",
          textRange: { startIndex: 3, type: "FROM_START_INDEX" },
        },
      },
      {
        deleteText: {
          cellLocation: { columnIndex: 1, rowIndex: 1 },
          objectId: "table_one",
          textRange: { type: "ALL" },
        },
      },
    ].map((request) => ({ requests: [request] }))
  );
  const read = success(
    await run(call(readPresentation, { account, presentation_id }))
  );
  assert.deepEqual(
    read.slides[0]?.texts.map((each) => each.text),
    ["ter"]
  );
  assert.deepEqual(
    read.slides[1]?.texts.map((each) => each.text),
    ["What we ship", "Item", "When", "Search"]
  );
  // Deleting from text that is not there is Google's refusal, passed on.
  const empty = await run(
    call(deleteText, {
      account,
      cell: { column: 1, row: 1 },
      object_id: "table_one",
      presentation_id,
    })
  );
  assert.ok(
    empty._tag === "Failure" && empty.failure instanceof ServiceRefused
  );
});

test("text is replaced across the deck or on some slides, and the count comes back", async () => {
  const { run } = slides();
  const account = "replace-a";
  const presentation_id = `deck-${account}`;
  const some = success(
    await run(
      call(replaceText, {
        account,
        find: "what",
        presentation_id,
        replace_with: "Who",
        slide_ids: ["p"],
      })
    )
  );
  const all = success(
    await run(
      call(replaceText, {
        account,
        find: "what",
        presentation_id,
        replace_with: "Who",
      })
    )
  );
  const strict = success(
    await run(
      call(replaceText, {
        account,
        find: "who",
        match_case: true,
        presentation_id,
        replace_with: "x",
      })
    )
  );
  assert.deepEqual(
    [
      some.occurrences_changed,
      all.occurrences_changed,
      strict.occurrences_changed,
    ],
    [0, 1, 0]
  );
});

test("slides are made, moved, copied and deleted, and images and tables put on them", async () => {
  const { run, sent } = slides();
  const account = "deck-a";
  const presentation_id = `deck-${account}`;
  const made = success(
    await run(
      call(createSlide, {
        account,
        insertion_index: 0,
        layout: "BLANK",
        presentation_id,
      })
    )
  );
  const onLayout = success(
    await run(
      call(createSlide, {
        account,
        layout: "TITLE",
        layout_id: "layout_title",
        presentation_id,
      })
    )
  );
  success(
    await run(
      call(moveSlides, {
        account,
        insertion_index: 3,
        presentation_id,
        slide_ids: [made.object_id],
      })
    )
  );
  const copy = success(
    await run(
      call(duplicateObject, { account, object_id: "p", presentation_id })
    )
  );
  const image = success(
    await run(
      call(createImage, {
        account,
        page_id: copy.object_id,
        presentation_id,
        height_pt: 200,
        url: "https://example.com/chart.png",
        width_pt: 300,
      })
    )
  );
  const table = success(
    await run(
      call(createTable, {
        account,
        columns: 3,
        page_id: "p",
        presentation_id,
        rows: 2,
      })
    )
  );
  success(
    await run(
      call(deleteObject, {
        account,
        object_id: onLayout.object_id,
        presentation_id,
      })
    )
  );
  const deck = success(
    await run(call(getPresentation, { account, presentation_id }))
  );
  assert.deepEqual(
    deck.slides.map((slide) => slide.object_id),
    ["p", copy.object_id, "slide_two", made.object_id]
  );
  assert.ok(
    deck.slides[1]?.elements.some(
      (each) => each.object_id === image.object_id && each.kind === "image"
    ) === true
  );
  assert.ok(
    deck.slides[0]?.elements.some(
      (each) => each.object_id === table.object_id && each.kind === "table"
    ) === true
  );
  const [first, second] = batches(sent);
  assert.deepEqual(first, {
    requests: [
      {
        createSlide: {
          insertionIndex: 0,
          slideLayoutReference: { predefinedLayout: "BLANK" },
        },
      },
    ],
  });
  assert.deepEqual(second, {
    requests: [
      { createSlide: { slideLayoutReference: { layoutId: "layout_title" } } },
    ],
  });
});

test("a raw batch is passed on with its revision, and a stale revision is Google's refusal", async () => {
  const { run, sent } = slides();
  const account = "raw-a";
  const presentation_id = `deck-${account}`;
  const answer = success(
    await run(
      call(batchUpdate, {
        account,
        presentation_id,
        required_revision_id: "rev1",
        requests: [
          { duplicateObject: { objectId: "p" } },
          { deleteObject: { objectId: "slide_two" } },
        ],
      })
    )
  );
  assert.equal(answer.revision_id, "rev2");
  assert.equal(answer.replies.length, 2);
  assert.deepEqual(answer.replies[1], {});
  assert.deepEqual(batches(sent)[0], {
    requests: [
      { duplicateObject: { objectId: "p" } },
      { deleteObject: { objectId: "slide_two" } },
    ],
    writeControl: { requiredRevisionId: "rev1" },
  });
  const stale = await run(
    call(deleteObject, {
      account,
      object_id: "p",
      presentation_id,
      required_revision_id: "rev1",
    })
  );
  assert.ok(
    stale._tag === "Failure" && stale.failure instanceof ServiceRefused
  );
  assert.equal(stale.failure.status, 400);
});

test("a change's wide event names the kinds of request, never the text sent", async () => {
  const { events, run } = watched();
  success(
    await run(
      call(insertText, {
        account: "event-a",
        object_id: "p_title",
        presentation_id: "deck-event-a",
        text: "Secret launch",
      })
    )
  );
  await Effect.runPromise(
    waitFor("the change's wide event", () => events.some(isChange), {
      seen: () => events,
    })
  );
  const written = JSON.stringify(events.find(isChange));
  assert.match(written, /"kinds":\["insertText"\],"requests":1/u);
  assert.equal(written.includes("Secret launch"), false);
});
