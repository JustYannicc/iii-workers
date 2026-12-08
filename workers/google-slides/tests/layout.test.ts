// Skipping, backgrounds, grouping, alt text, order, bullets, alignment, lines and videos against
// the fake of Google Slides: what Google is sent, and the deck after.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";
import { call } from "iii-effect";

import {
  alignText,
  createLine,
  createShape,
  createVideo,
  getPresentation,
  groupObjects,
  orderObjects,
  ServiceRefused,
  setAltText,
  setBackground,
  setBullets,
  skipSlide,
  ungroupObjects,
} from "../src/contracts.ts";
import { slides } from "./harness.ts";

const Batch = Schema.Struct({ requests: Schema.Array(Schema.Unknown) });

const requests = (sent: readonly { path: string; body?: unknown }[]) =>
  sent
    .filter((each) => each.path.endsWith(":batchUpdate"))
    .flatMap((each) => Schema.decodeUnknownSync(Batch)(each.body).requests);

await test("a slide is skipped and given a background colour", async () => {
  const { run, sent } = slides();
  const base = { account: "lay-a", presentation_id: "deck-lay-a" };
  const skipped = await run(
    call(skipSlide, { ...base, skipped: true, slide_id: "slide_two" })
  );
  const painted = await run(
    call(setBackground, { ...base, color: "#FF0000", slide_id: "p" })
  );
  assert.ok(skipped._tag === "Success" && painted._tag === "Success");
  assert.deepEqual(requests(sent), [
    {
      updateSlideProperties: {
        fields: "isSkipped",
        objectId: "slide_two",
        slideProperties: { isSkipped: true },
      },
    },
    {
      updatePageProperties: {
        fields: "pageBackgroundFill.solidFill.color",
        objectId: "p",
        pageProperties: {
          pageBackgroundFill: {
            solidFill: { color: { rgbColor: { blue: 0, green: 0, red: 1 } } },
          },
        },
      },
    },
  ]);
  const deck = await run(call(getPresentation, base));
  assert.ok(deck._tag === "Success");
  assert.deepEqual(
    deck.success.slides.map((slide) => slide.skipped),
    [false, true]
  );
});

await test("elements are grouped and ungrouped, reordered, and given alt text", async () => {
  const { run, sent } = slides();
  const base = { account: "lay-b", presentation_id: "deck-lay-b" };
  const box = await run(
    call(createShape, {
      ...base,
      height_pt: 10,
      object_id: "box_one",
      page_id: "p",
      shape_type: "RECTANGLE",
      width_pt: 10,
    })
  );
  assert.ok(box._tag === "Success");
  // The title is a placeholder, which Google does not group.
  const refused = await run(
    call(groupObjects, { ...base, object_ids: ["p_title", "box_one"] })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof ServiceRefused
  );
  const box2 = await run(
    call(createShape, {
      ...base,
      height_pt: 10,
      object_id: "box_two",
      page_id: "p",
      shape_type: "ELLIPSE",
      width_pt: 10,
    })
  );
  assert.ok(box2._tag === "Success");
  const grouped = await run(
    call(groupObjects, {
      ...base,
      object_id: "group_one",
      object_ids: ["box_one", "box_two"],
    })
  );
  assert.ok(grouped._tag === "Success");
  assert.equal(grouped.success.object_id, "group_one");
  let deck = await run(call(getPresentation, base));
  assert.ok(deck._tag === "Success");
  assert.deepEqual(
    deck.success.slides[0]?.elements.map((each) => [
      each.object_id,
      each.group_id,
    ]),
    [
      ["p_title", null],
      ["group_one", null],
      ["box_one", "group_one"],
      ["box_two", "group_one"],
    ]
  );
  // A member of a group is not reordered on its own, as Google refuses.
  const member = await run(
    call(orderObjects, { ...base, object_ids: ["box_one"], operation: "front" })
  );
  assert.ok(
    member._tag === "Failure" && member.failure instanceof ServiceRefused
  );
  const back = await run(
    call(orderObjects, {
      ...base,
      object_ids: ["group_one"],
      operation: "back",
    })
  );
  const alt = await run(
    call(setAltText, {
      ...base,
      description: "A red box",
      object_id: "group_one",
    })
  );
  const ungrouped = await run(
    call(ungroupObjects, { ...base, group_ids: ["group_one"] })
  );
  assert.ok(
    back._tag === "Success" &&
      alt._tag === "Success" &&
      ungrouped._tag === "Success"
  );
  deck = await run(call(getPresentation, base));
  assert.ok(deck._tag === "Success");
  assert.deepEqual(
    deck.success.slides[0]?.elements.map((each) => each.object_id),
    ["box_one", "box_two", "p_title"]
  );
  assert.deepEqual(requests(sent).slice(-3), [
    {
      updatePageElementsZOrder: {
        operation: "SEND_TO_BACK",
        pageElementObjectIds: ["group_one"],
      },
    },
    {
      updatePageElementAltText: {
        description: "A red box",
        objectId: "group_one",
      },
    },
    { ungroupObjects: { objectIds: ["group_one"] } },
  ]);
});

await test("paragraphs get bullets, lose them, and are aligned", async () => {
  const { run, sent } = slides();
  const base = { account: "lay-c", presentation_id: "deck-lay-c" };
  const results = [
    await run(
      call(setBullets, {
        ...base,
        object_id: "p_title",
        preset: "NUMBERED_DIGIT_ALPHA_ROMAN",
      })
    ),
    await run(
      call(setBullets, {
        ...base,
        end_index: 4,
        object_id: "p_title",
        preset: "none",
        start_index: 0,
      })
    ),
    await run(
      call(alignText, {
        ...base,
        alignment: "center",
        cell: { column: 0, row: 1 },
        object_id: "table_one",
      })
    ),
  ];
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Success", "Success", "Success"]
  );
  assert.deepEqual(requests(sent), [
    {
      createParagraphBullets: {
        bulletPreset: "NUMBERED_DIGIT_ALPHA_ROMAN",
        objectId: "p_title",
        textRange: { type: "ALL" },
      },
    },
    {
      deleteParagraphBullets: {
        objectId: "p_title",
        textRange: { endIndex: 4, startIndex: 0, type: "FIXED_RANGE" },
      },
    },
    {
      updateParagraphStyle: {
        cellLocation: { columnIndex: 0, rowIndex: 1 },
        fields: "alignment",
        objectId: "table_one",
        style: { alignment: "CENTER" },
        textRange: { type: "ALL" },
      },
    },
  ]);
});

await test("a line and a YouTube video go on a slide, and come back as such", async () => {
  const { run, sent } = slides();
  const base = { account: "lay-d", presentation_id: "deck-lay-d" };
  const line = await run(
    call(createLine, {
      ...base,
      category: "bent",
      height_pt: 50,
      page_id: "p",
      width_pt: 100,
      x_pt: 10,
      y_pt: 20,
    })
  );
  const video = await run(
    call(createVideo, { ...base, page_id: "p", youtube_id: "dQw4w9WgXcQ" })
  );
  assert.ok(line._tag === "Success" && video._tag === "Success");
  const [made, played] = requests(sent);
  assert.deepEqual(made, {
    createLine: {
      category: "BENT",
      elementProperties: {
        pageObjectId: "p",
        size: {
          height: { magnitude: 50, unit: "PT" },
          width: { magnitude: 100, unit: "PT" },
        },
        transform: {
          scaleX: 1,
          scaleY: 1,
          translateX: 10,
          translateY: 20,
          unit: "PT",
        },
      },
    },
  });
  assert.deepEqual(played, {
    createVideo: {
      elementProperties: { pageObjectId: "p" },
      id: "dQw4w9WgXcQ",
      source: "YOUTUBE",
    },
  });
  const deck = await run(call(getPresentation, base));
  assert.ok(deck._tag === "Success");
  assert.deepEqual(
    deck.success.slides[0]?.elements
      .filter((each) =>
        [line.success.object_id, video.success.object_id].includes(
          each.object_id
        )
      )
      .map((each) => each.kind),
    ["line", "video"]
  );
});
