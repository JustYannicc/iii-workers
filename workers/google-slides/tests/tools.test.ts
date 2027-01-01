import "iii-effect/private";
import assert from "node:assert/strict";

import { askedAtEveryStep, toolReply } from "connect/testing";
import { Effect, Option, Result, Schema } from "effect";
import { bytesOf, MOST_BYTES } from "google-suite/answer-size";
import { googleBlocked, googleDeclined } from "google-suite/testing/tools";
import { toolContent } from "google-suite/tool-content";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  getPage,
  getPresentation,
  readPresentation,
} from "../src/contracts.ts";
import { Page, Presentation } from "../src/google.ts";
import { slidesTools as tools } from "../src/tools.ts";
import { answer, deck, options, table, world } from "./tool-harness.ts";
import slide from "./tool-slide.json" with { type: "json" };

const input = { account: "work", presentation_id: "deck" };
const pageInput = { ...input, page_id: "slide:2" };
const second = { ...input, from_slide: 2 };

const readAll = async ({ run }: ReturnType<typeof world>) => {
  const description = await run(call(getPresentation, second));
  const reading = await run(call(readPresentation, second));
  const single = await run(call(getPage, pageInput));
  assert.ok(
    Result.isSuccess(description) &&
      Result.isSuccess(reading) &&
      Result.isSuccess(single)
  );
  assert.equal(description.success.next_slide, 3);
  assert.equal(description.success.slides_truncated, true);
  assert.equal(description.success.slides[0]?.skipped, true);
  assert.equal(description.success.slides[0]?.notes_object_id, "speaker");
  assert.deepEqual(
    description.success.slides[0]?.elements,
    single.success.elements
  );
  assert.equal(single.success.elements[1]?.text_truncated, true);
  assert.equal(reading.success.next_slide, 3);
  assert.equal(reading.success.truncated, true);
  assert.equal(reading.success.slides[0]?.notes, "Private notes");
  return [description.success, reading.success, single.success];
};

test("the same page, description and text come back on both routes, from the requested slide", async () => {
  assert.deepEqual(tools.marks, {
    read_presentation: "reads",
    read_slide_page: "reads",
  });
  const api = world(answer, "api");
  const via = world();
  assert.deepEqual(await readAll(via), await readAll(api));
  assert.equal(api.toApi.length, 3);
  assert.deepEqual(api.sent, []);
  assert.deepEqual([...via.toApi, ...via.faults], []);
  const account = "work";
  const presentationId = "deck";
  const lookup = { account, service: "google-slides" };
  assert.deepEqual(via.lookups, [lookup, lookup, lookup]);
  assert.deepEqual(api.lookups, via.lookups);
  assert.deepEqual(via.sent, [
    {
      account,
      tool: "read_presentation",
      arguments: {
        presentationId,
        fields: [
          "presentationId",
          "title",
          "locale",
          "revisionId",
          "pageSize",
          "layouts(objectId,layoutProperties(name,displayName))",
          "slides(objectId,pageType,pageElements,slideProperties(layoutObjectId,isSkipped,notesPage.notesProperties.speakerNotesObjectId))",
        ],
      },
    },
    {
      account,
      tool: "read_presentation",
      arguments: {
        presentationId,
        fields: [
          "presentationId",
          "title",
          "slides.objectId",
          "slides.pageElements(objectId,shape.text,table.tableRows,elementGroup.children)",
          "slides.slideProperties.notesPage(notesProperties.speakerNotesObjectId,pageElements(objectId,shape.text,elementGroup.children))",
        ],
      },
    },
    {
      account,
      tool: "read_slide_page",
      arguments: {
        presentationId,
        pageId: "slide:2",
        fields: [
          "objectId",
          "pageType",
          "pageElements",
          "slideProperties(layoutObjectId,isSkipped,notesPage.notesProperties.speakerNotesObjectId)",
        ],
      },
    },
  ]);
  await Effect.runPromise(
    waitFor(
      "the three reads",
      () => via.events.filter((event) => "google-slides" in event).length >= 3
    )
  );
  assert.doesNotMatch(
    JSON.stringify(via.events),
    /Quarterly|Revenue|Private notes|Two columns/u
  );
});

const parts = async ({ run }: ReturnType<typeof world>) => {
  const described = await run(call(getPresentation, input));
  const read = await run(call(readPresentation, input));
  assert.ok(Result.isSuccess(described) && Result.isSuccess(read));
  for (const part of [described.success, read.success]) {
    assert.equal(part.next_slide, 2);
    assert.ok(bytesOf(JSON.stringify(part)) < MOST_BYTES);
  }
  assert.equal(described.success.slides[0]?.elements[0]?.text_truncated, true);
  assert.equal(read.success.truncated, true);
  const last = await run(call(readPresentation, second));
  assert.ok(Result.isSuccess(last));
  assert.equal(last.success.next_slide, null);
  assert.equal(last.success.slides[0]?.notes, "Private notes");
  return [described.success, read.success, last.success];
};

test("the title counts toward the byte limit, and both routes continue at the same slide", async () => {
  const presentation = {
    ...deck,
    title: "界".repeat(26_000),
    slides: [
      {
        objectId: "big",
        pageElements: Array.from({ length: 4 }, (_, i) =>
          table(`table${i}`, "界".repeat(2000))
        ),
      },
      slide,
    ],
  };
  const api = world(answer, "api", presentation, {});
  const via = world(
    () => toolReply.answers({ content: presentation }),
    "tools",
    presentation,
    {}
  );
  assert.deepEqual(await parts(via), await parts(api));
  assert.deepEqual([...via.faults, ...via.toApi], []);
});

test("a description cannot silently lose elements when a single slide exceeds the limit without text", async () => {
  const large = {
    presentationId: "deck",
    slides: [
      {
        objectId: "full",
        pageElements: Array.from({ length: 500 }, (_, i) => ({
          objectId: `object${i}`,
        })),
      },
    ],
  };
  const via = world(() => toolReply.answers({ content: large }));
  const result = await via.run(call(getPresentation, input));
  assert.ok(Result.isFailure(result));
  assert.equal(result.failure._tag, "UnexpectedAnswer");
  assert.deepEqual([...via.faults, ...via.toApi], []);
});

test("a bad slide number or page id is refused before any request", async () => {
  const via = world();
  const results = [
    await via.run(call(getPresentation, { ...input, from_slide: 0 })),
    await via.run(call(readPresentation, { ...input, from_slide: -1 })),
    await via.run(call(getPage, { ...input, page_id: "../page" })),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "CallFailed"
    );
    assert.equal(result.failure.code, "invalid_input");
  }
  assert.deepEqual([...via.lookups, ...via.sent, ...via.toApi], []);
});

test("an unknown route stops before a request, including for the default account", async () => {
  const via = world(answer, "unknown");
  const result = await via.run(
    call(getPresentation, { presentation_id: "deck" })
  );
  assert.ok(Result.isFailure(result));
  assert.equal(result.failure._tag, "ServiceUnavailable");
  assert.deepEqual(via.lookups, [{ service: "google-slides" }]);
  assert.deepEqual([...via.sent, ...via.toApi], []);
});

test.each([
  ["the person declines", googleDeclined, "person"],
  ["the administrator blocks it", googleBlocked, "administrator"],
  ["a 429", toolReply.http(429), "limit"],
  ["no answer", toolReply.breaks, "ServiceUnavailable"],
  ["missing content", toolReply.answers({}), "UnexpectedAnswer"],
  ["an empty object", toolReply.answers({ content: {} }), "UnexpectedAnswer"],
  [
    "other ids",
    toolReply.answers({
      content: { presentationId: "other", objectId: "other" },
    }),
    "UnexpectedAnswer",
  ],
  [
    "bad elements",
    toolReply.answers({
      content: {
        ...deck,
        objectId: slide.objectId,
        slides: [{ objectId: "slide", pageElements: [{}] }],
        pageElements: [{}],
      },
    }),
    "UnexpectedAnswer",
  ],
] as const)(
  "no API request or empty success after %s",
  async (_, reply, expected) => {
    const via = world(() => reply);
    const results = [
      await via.run(call(getPresentation, input)),
      await via.run(call(readPresentation, input)),
      await via.run(call(getPage, pageInput)),
    ];
    for (const result of results) {
      assert.ok(result._tag === "Failure");
      const { failure } = result;
      assert.equal(
        failure._tag === "ToolRefused" ? failure.by : failure._tag,
        expected
      );
      assert.doesNotMatch(
        failure.message,
        /Quarterly|Private notes|Google's words/u
      );
    }
    assert.equal(via.sent.length, 3);
    assert.deepEqual([...via.toApi, ...via.faults], []);
  }
);

// Google's published output schema allows only an object. Exercise the other encoding separately.
test("content as text must hold exactly one JSON object of the right shape", () => {
  const decode = Schema.decodeUnknownOption(toolContent(Presentation));
  const readPage = Schema.decodeUnknownOption(toolContent(Page));
  const sized = {
    ...deck,
    pageSize: { width: { unit: "PT", magnitude: 720 } },
  };
  assert.deepEqual(
    decode({ content: JSON.stringify(sized) }),
    Option.some({ content: sized })
  );
  assert.deepEqual(
    readPage({ content: JSON.stringify(slide) }),
    Option.some({ content: slide })
  );
  for (const content of [
    null,
    false,
    1,
    [],
    "null",
    "[]",
    "{}",
    "bad",
    JSON.stringify(JSON.stringify(deck)),
    JSON.stringify({ ...deck, slides: false }),
  ]) {
    assert.ok(Option.isNone(decode({ content })));
    assert.ok(Option.isNone(readPage({ content })));
  }
});

test("each read can resume after Google's question without reaching the API", async () => {
  assert.equal(await askedAtEveryStep(getPresentation, input, options), 1);
  assert.equal(await askedAtEveryStep(readPresentation, input, options), 1);
  assert.equal(await askedAtEveryStep(getPage, pageInput, options), 1);
});
