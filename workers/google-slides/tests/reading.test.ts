// The reading functions against Google's documented answers: what they ask connect to send, and
// how a presentation is described. No engine, no connect, no Google.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { Effect } from "effect";
import { bytesOf } from "google-suite/answer-size";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  getPage,
  getPresentation,
  getThumbnail,
  readPresentation,
  ServiceRefused,
  UnexpectedAnswer,
} from "../src/contracts.ts";
import { MOST_BYTES } from "../src/thumbnail.ts";
import { imageHost, slides, watched } from "./harness.ts";

const EMU = 12_700;
const text = (content: string) => ({
  textElements: [
    { endIndex: content.length, paragraphMarker: {}, startIndex: 0 },
    { endIndex: content.length, startIndex: 0, textRun: { content } },
  ],
});

const textBox = (objectId: string, content: string) => ({
  objectId,
  shape: { shapeType: "TEXT_BOX", text: text(content) },
});

// A presentations.get answer as Google documents it: lengths in EMU, text ending in a newline,
// zero fields left out, a group with members, a table, and notes on the first slide only.
// https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations#Presentation
const DECK = {
  layouts: [
    {
      layoutProperties: {
        displayName: "Title and body",
        name: "TITLE_AND_BODY",
      },
      objectId: "l1",
      pageType: "LAYOUT",
    },
  ],
  locale: "en",
  masters: [{ objectId: "m1", pageType: "MASTER" }],
  pageSize: {
    height: { magnitude: 5_143_500, unit: "EMU" },
    width: { magnitude: 9_144_000, unit: "EMU" },
  },
  presentationId: "deck1",
  revisionId: "r7",
  slides: [
    {
      objectId: "s1",
      pageElements: [
        {
          objectId: "title1",
          shape: {
            placeholder: { parentObjectId: "l1_t", type: "TITLE" },
            shapeType: "TEXT_BOX",
            text: text("Plan for May\n"),
          },
          size: {
            height: { magnitude: 50 * EMU, unit: "EMU" },
            width: { magnitude: 300 * EMU, unit: "EMU" },
          },
          transform: {
            scaleX: 2,
            scaleY: 1,
            translateX: 36 * EMU,
            translateY: 18 * EMU,
            unit: "EMU",
          },
        },
        {
          elementGroup: {
            children: [
              {
                objectId: "box1",
                shape: { shapeType: "RECTANGLE", text: text("Inside\n") },
                size: {
                  height: { magnitude: 10 * EMU, unit: "EMU" },
                  width: { magnitude: 20 * EMU, unit: "EMU" },
                },
                // Relative to the group.
                transform: {
                  scaleX: 1,
                  scaleY: 1,
                  translateX: 10 * EMU,
                  translateY: 5 * EMU,
                  unit: "EMU",
                },
              },
            ],
          },
          objectId: "group1",
          transform: {
            scaleX: 2,
            scaleY: 1,
            translateX: 100 * EMU,
            translateY: 200 * EMU,
            unit: "EMU",
          },
        },
        {
          objectId: "table1",
          table: {
            columns: 2,
            rows: 1,
            tableRows: [
              {
                tableCells: [
                  { location: {}, text: text("A\n") },
                  { location: { columnIndex: 1 }, text: text("B\n") },
                ],
              },
            ],
          },
        },
        {
          image: { contentUrl: "https://lh3.example.com/i" },
          objectId: "img1",
        },
      ],
      pageType: "SLIDE",
      slideProperties: {
        layoutObjectId: "l1",
        masterObjectId: "m1",
        notesPage: {
          notesProperties: { speakerNotesObjectId: "s1n" },
          objectId: "s1notes",
          pageElements: [textBox("s1n", "Say hello\n")],
          pageType: "NOTES",
        },
      },
    },
    {
      objectId: "s2",
      pageType: "SLIDE",
      slideProperties: {
        isSkipped: true,
        layoutObjectId: "l1",
        notesPage: {
          notesProperties: { speakerNotesObjectId: "s2n" },
          objectId: "s2notes",
        },
      },
    },
  ],
  title: "Plans",
};

const isRead = (event: object) => "google-slides" in event;

test("a presentation is described in points, its groups opened and its texts cut at the setting", async () => {
  const { run, sent } = slides(
    { body: DECK, status: 200 },
    {
      elementTextLimit: 4,
      slideLimit: 1,
    }
  );
  const result = await run(
    call(getPresentation, { account: "work", presentation_id: "deck1" })
  );
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/v1/presentations/deck1",
      // Not the masters, nor the layouts' own elements.
      query: {
        fields:
          "presentationId,title,locale,revisionId,pageSize,layouts(objectId,layoutProperties),slides",
      },
      service: "google-slides",
    },
  ]);
  assert.ok(result._tag === "Success");
  const deck = result.success;
  assert.equal(
    deck.edit_link,
    "https://docs.google.com/presentation/d/deck1/edit"
  );
  assert.equal(deck.width_pt, 720);
  assert.equal(deck.height_pt, 405);
  assert.equal(deck.slide_count, 2);
  assert.equal(deck.slides_truncated, true);
  assert.equal(deck.next_slide, 2);
  assert.deepEqual(deck.layouts, [
    { display_name: "Title and body", name: "TITLE_AND_BODY", object_id: "l1" },
  ]);
  assert.equal(deck.slides.length, 1);
  const [slide] = deck.slides;
  assert.equal(slide?.notes_object_id, "s1n");
  assert.equal(slide?.layout_id, "l1");
  assert.deepEqual(slide?.elements[0], {
    group_id: null,
    height_pt: 50,
    kind: "shape",
    object_id: "title1",
    placeholder: "TITLE",
    shape_type: "TEXT_BOX",
    text: "Plan",
    text_truncated: true,
    width_pt: 600,
    x_pt: 36,
    y_pt: 18,
  });
  assert.deepEqual(
    slide?.elements.map((each) => [
      each.object_id,
      each.kind,
      each.group_id,
      each.text,
    ]),
    [
      ["title1", "shape", null, "Plan"],
      ["group1", "group", null, null],
      ["box1", "shape", "group1", "Insi"],
      ["table1", "table", null, "A\tB"],
      ["img1", "image", null, null],
    ]
  );
  // A member is placed relative to its group: twice as wide, at 2 * 10 + 100, 5 + 200.
  const box = slide?.elements.find((each) => each.object_id === "box1");
  assert.deepEqual(
    [box?.x_pt, box?.y_pt, box?.width_pt, box?.height_pt],
    [120, 205, 40, 10]
  );
});

test("reading a presentation gives every text in order with its object id, table cells and notes", async () => {
  const { run } = slides({ body: DECK, status: 200 });
  const result = await run(
    call(readPresentation, { presentation_id: "deck1" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    next_slide: null,
    presentation_id: "deck1",
    slide_count: 2,
    slides: [
      {
        notes: "Say hello",
        notes_object_id: "s1n",
        object_id: "s1",
        texts: [
          {
            column: null,
            object_id: "title1",
            row: null,
            text: "Plan for May",
          },
          { column: null, object_id: "box1", row: null, text: "Inside" },
          { column: 0, object_id: "table1", row: 0, text: "A" },
          { column: 1, object_id: "table1", row: 0, text: "B" },
        ],
      },
      { notes: null, notes_object_id: "s2n", object_id: "s2", texts: [] },
    ],
    title: "Plans",
    truncated: false,
  });
});

test("a reading longer than textLimit is cut there and says so", async () => {
  const { run } = slides({ body: DECK, status: 200 }, { textLimit: 14 });
  const result = await run(
    call(readPresentation, { presentation_id: "deck1" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.truncated, true);
  assert.deepEqual(
    result.success.slides[0]?.texts.map((each) => each.text),
    ["Plan for May", "In"]
  );
  assert.equal(result.success.slides[0]?.notes, null);
  assert.equal(result.success.next_slide, 2);
});

/** A deck of slides alike, each full of short texts: far more ids and places than text. */
const LONG = {
  ...DECK,
  slides: Array.from({ length: 60 }, (_slide, at) => ({
    objectId: `slide${at + 1}`,
    pageElements: Array.from({ length: 30 }, (_box, box) =>
      textBox(`slide${at + 1}_box${box}`, `${at + 1}.${box}\n`)
    ),
    pageType: "SLIDE",
  })),
};

test("a first slide that is too much alone is cut to what arrives, and the next one starts a new part", async () => {
  const [first, ...rest] = LONG.slides;
  const { run } = slides({
    body: {
      ...LONG,
      slides: [
        {
          ...first,
          pageElements: [textBox("big", `${"\u6F22".repeat(40_000)}\n`)],
        },
        ...rest,
      ],
    },
    status: 200,
  });
  const result = await run(
    call(readPresentation, { presentation_id: "deck1" })
  );
  assert.ok(result._tag === "Success");
  const { next_slide, slide_count, truncated } = result.success;
  assert.deepEqual(
    { next_slide, slide_count, truncated },
    { next_slide: 2, slide_count: 60, truncated: true }
  );
  const size = bytesOf(JSON.stringify(result.success));
  assert.ok(size > 60_000 && size < 90_000, String(size));
  // Past the end there is nothing, and the count says why.
  const past = await run(
    call(readPresentation, { from_slide: 61, presentation_id: "deck1" })
  );
  assert.ok(past._tag === "Success");
  assert.deepEqual(past.success.slides, []);
  assert.equal(past.success.slide_count, 60);
});

test("a slide of long texts is described with less of them rather than not arriving", async () => {
  const { run } = slides(
    {
      body: {
        ...DECK,
        slides: [
          {
            objectId: "s1",
            pageElements: Array.from({ length: 12 }, (_box, at) =>
              textBox(`box${at}`, `${"\u6F22".repeat(9000)}\n`)
            ),
            pageType: "SLIDE",
          },
        ],
      },
      status: 200,
    },
    { elementTextLimit: 10_000 }
  );
  const result = await run(call(getPresentation, { presentation_id: "deck1" }));
  assert.ok(result._tag === "Success");
  assert.ok(bytesOf(JSON.stringify(result.success)) < 90_000);
  const elements = result.success.slides[0]?.elements ?? [];
  assert.equal(elements.length, 12);
  assert.ok(elements.every((each) => each.text_truncated));
  assert.ok(elements.every((each) => (each.text?.length ?? 0) > 1000));
});

type Runs = ReturnType<typeof slides>["run"];

test.each([
  [
    "described",
    async (run: Runs, from_slide: number) =>
      await run(
        call(getPresentation, { from_slide, presentation_id: "deck1" })
      ),
  ],
  [
    "read",
    async (run: Runs, from_slide: number) =>
      await run(
        call(readPresentation, { from_slide, presentation_id: "deck1" })
      ),
  ],
] as const)(
  "a long presentation is %s in parts that stay small, every slide once and in order",
  async (_, ask) => {
    const { run } = slides({ body: LONG, status: 200 });
    const seen: string[] = [];
    let parts = 0;
    let from: number | null = 1;
    while (from !== null) {
      // oxlint-disable-next-line no-await-in-loop -- each part says where the next one starts.
      const part: Awaited<ReturnType<typeof ask>> = await ask(run, from);
      assert.ok(part._tag === "Success");
      assert.ok(bytesOf(JSON.stringify(part.success)) < 90_000);
      for (const { object_id } of part.success.slides) {
        seen.push(object_id);
      }
      from = part.success.next_slide;
      parts += 1;
    }
    assert.ok(parts > 1);
    assert.deepEqual(
      seen,
      LONG.slides.map((each) => each.objectId)
    );
  }
);

const PNG = Uint8Array.from([137, 80, 78, 71]);

test("a page is read by its id, and a thumbnail is the PNG itself, never Google's link to it", async () => {
  const { fetched, host } = imageHost(PNG);
  const { run, sent } = slides(
    (asked) =>
      asked.path.endsWith("/thumbnail")
        ? {
            body: {
              contentUrl: "https://lh7.googleusercontent.com/t.png",
              height: 113,
              width: 200,
            },
            status: 200,
          }
        : { body: DECK.slides[0], status: 200 },
    {},
    host
  );
  const page = await run(
    call(getPage, { page_id: "s1", presentation_id: "deck1" })
  );
  const thumbnail = await run(
    call(getThumbnail, {
      page_id: "g1:x",
      presentation_id: "deck1",
      size: "small",
    })
  );
  assert.ok(page._tag === "Success");
  assert.equal(page.success.page_type, "SLIDE");
  assert.equal(page.success.elements.length, 5);
  assert.ok(thumbnail._tag === "Success");
  assert.deepEqual(thumbnail.success, {
    base64: Buffer.from(PNG).toString("base64"),
    height: 113,
    mime_type: "image/png",
    width: 200,
  });
  assert.deepEqual(fetched, ["https://lh7.googleusercontent.com/t.png"]);
  assert.deepEqual(
    sent.map((each) => [each.path, each.query]),
    [
      ["/v1/presentations/deck1/pages/s1", undefined],
      [
        "/v1/presentations/deck1/pages/g1%3Ax/thumbnail",
        {
          "thumbnailProperties.mimeType": "PNG",
          "thumbnailProperties.thumbnailSize": "SMALL",
        },
      ],
    ]
  );
});

test("a thumbnail larger than the cap the contract says is refused", async () => {
  const { host } = imageHost(new Uint8Array(MOST_BYTES + 1));
  const { run } = slides(
    () => ({
      body: {
        contentUrl: "https://lh7.googleusercontent.com/t.png",
        height: 1,
        width: 1,
      },
      status: 200,
    }),
    {},
    host
  );
  const thumbnail = await run(
    call(getThumbnail, { page_id: "p", presentation_id: "deck1" })
  );
  assert.ok(thumbnail._tag === "Failure");
  assert.ok(thumbnail.failure instanceof UnexpectedAnswer);
  assert.match(getThumbnail.description, /at most 8 MB/u);
  assert.equal(MOST_BYTES, 8 * 1024 * 1024);
});

test("a thumbnail link anywhere but Google's image host is not fetched, and is not told", async () => {
  const { fetched, host } = imageHost(PNG);
  const { run } = slides(
    () => ({
      body: {
        contentUrl: "https://googleusercontent.com.example.net/t.png",
        height: 1,
        width: 1,
      },
      status: 200,
    }),
    {},
    host
  );
  const thumbnail = await run(
    call(getThumbnail, { page_id: "p", presentation_id: "deck1" })
  );
  assert.deepEqual(fetched, []);
  assert.ok(thumbnail._tag === "Failure");
  assert.ok(thumbnail.failure instanceof UnexpectedAnswer);
  assert.doesNotMatch(thumbnail.failure.message, /example\.net|t\.png/u);
});

test("an id that would change the address is refused before anything is sent", async () => {
  const { run, sent } = slides();
  const results = [
    await run(call(getPresentation, { presentation_id: "../x" })),
    await run(call(getPage, { page_id: "../x", presentation_id: "deck-work" })),
    await run(
      call(getThumbnail, {
        page_id: "s1/thumbnail?",
        presentation_id: "deck-work",
      })
    ),
  ];
  assert.deepEqual(
    results.map((result) => result._tag),
    ["Failure", "Failure", "Failure"]
  );
  assert.equal(sent.length, 0);
});

test("Google's refusal reaches the caller by its status and code, never its words", async () => {
  const { run } = slides({
    body: {
      error: {
        code: 404,
        message: "Requested entity was not found.",
        status: "NOT_FOUND",
      },
    },
    status: 404,
  });
  const result = await run(call(getPresentation, { presentation_id: "gone1" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), {
    code: "NOT_FOUND",
    status: 404,
  });
  assert.ok(!result.failure.message.includes("Requested entity"));
});

test("the wide event names the presentation and counts slides, but carries no title or text", async () => {
  const { events, run } = watched(() => ({ body: DECK, status: 200 }));
  await run(call(readPresentation, { presentation_id: "deck1" }));
  await Effect.runPromise(
    waitFor("the read's wide event", () => events.some(isRead), {
      seen: () => events,
    })
  );
  const written = JSON.stringify(events.find(isRead));
  assert.match(written, /"presentation":"deck1"/u);
  assert.match(written, /"slides":2/u);
  for (const secret of ["Plans", "Plan for May", "Say hello", "Inside"]) {
    assert.equal(written.includes(secret), false, secret);
  }
});
