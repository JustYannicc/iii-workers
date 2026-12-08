// The changing functions against the fake of Google Slides, which applies batchUpdate requests to
// a deck in memory and refuses what Google refuses (a field it does not know, deleting text that
// is not there, a stale revision). Each test uses its own account, so its own deck.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import type { WideEvent } from "evlog";
import { call, waitFor } from "iii-effect";

import {
  batchUpdate,
  createImage,
  createPresentation,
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
import { slides, watched } from "./harness.ts";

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

await test("speaker notes are replaced: the old text deleted, the new inserted, at the revision read", async () => {
  const { run, sent } = slides();
  const account = "notes-a";
  const changed = success(
    await run(
      call(updateNotes, {
        account,
        presentation_id: `deck-${account}`,
        slide_id: "p",
        text: "Start with the demo.",
      })
    )
  );
  // Only the slides' ids and properties are read, notes pages among them.
  assert.deepEqual(sent[0]?.query, {
    fields: "presentationId,revisionId,slides(objectId,slideProperties)",
  });
  assert.deepEqual(changed, {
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
            text: "Start with the demo.",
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
  assert.equal(read.slides[0]?.notes, "Start with the demo.");
});

await test("notes that do not exist yet are only inserted, and clearing empty notes sends nothing", async () => {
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

await test("notes of a slide the deck does not have are ObjectNotFound, and nothing is changed", async () => {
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

await test("a move or scale is sent as an absolute transform worked out from the element, at the revision read", async () => {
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

await test("an element inside a group is not moved on its own: GroupedElement, and nothing is sent", async () => {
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

await test("a style with no field, or a size with one length, is refused before anything is sent", async () => {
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

await test("a shape is made, filled and styled; its id comes from Google's reply", async () => {
  const { run, sent } = slides();
  const account = "shape-a";
  const presentation_id = `deck-${account}`;
  const shape = success(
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
  assert.equal(shape.object_id, "box_1");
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

await test("text is deleted all, from an index, or in a range, in a shape or a table cell", async () => {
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

await test("text is replaced across the deck or on some slides, and the count comes back", async () => {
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

await test("slides are made, moved, copied and deleted, and images and tables put on them", async () => {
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

await test("a raw batch is passed on with its revision, and a stale revision is Google's refusal", async () => {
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

await test("a new presentation answers its id, link and first slide", async () => {
  const { run, sent } = slides();
  const made = success(
    await run(
      call(createPresentation, { account: "new-a", title: "Board review" })
    )
  );
  assert.deepEqual(sent[0]?.body, { title: "Board review" });
  assert.equal(made.slide_ids.length, 1);
  assert.equal(
    made.edit_link,
    `https://docs.google.com/presentation/d/${made.presentation_id}/edit`
  );
});

await test("a change's wide event names the kinds of request, never the text sent", async () => {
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
