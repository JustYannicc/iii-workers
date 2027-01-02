// What runs without asking: which of Google's requests a batch takes, down to each field; and what
// would reach others, which refuses and names the function that asks the person.
import assert from "node:assert/strict";

import { thatAsk, untyped } from "google-suite/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  batchUpdate,
  createComment,
  createImage,
  describeCreateComment,
  describePublishPresentation,
  describeResolveComment,
  NeedsAnotherRoute,
  publishPresentation,
  resolveComment,
  styleText,
} from "../src/contracts.ts";
import { REQUESTS } from "../src/contracts/requests.ts";
import { handlers } from "../src/functions.ts";
import { slides } from "./harness.ts";

const DECK = "deck-work";
type Request = (typeof batchUpdate.input.Type)["requests"][number];
/** A batch as a caller without the contract's types sends it, refused ones too. */
const batch = async (
  requests: readonly Request[],
  said: { readonly resets?: readonly string[] } = {}
) => {
  const { run, sent } = slides({
    body: { presentationId: DECK, replies: [] },
    status: 200,
  });
  const result = await run(
    call(untyped(batchUpdate), { presentation_id: DECK, requests, ...said })
  );
  return {
    failure: result._tag === "Failure" ? String(result.failure) : "",
    sent: sent.length,
  };
};

const CHARTS = [
  "createSheetsChart",
  "refreshSheetsChart",
  "replaceAllShapesWithSheetsChart",
] as const;

test("a refused request repeats neither the extra field nor the text to insert", async () => {
  const { failure, sent } = await batch([
    { insertText: { text: "private slide text", privateColumn: true } },
  ]);
  assert.match(failure, /no field … in Google's InsertTextRequest/u);
  assert.doesNotMatch(failure, /privateColumn|private slide text/u);
  assert.equal(sent, 0);
});

test("a batch takes every kind on its list, and none beside it", async () => {
  const all = await batch(
    REQUESTS.map((kind) => ({
      [kind]: kind === "createVideo" ? { source: "YOUTUBE" } : {},
    }))
  );
  assert.deepEqual(all, { failure: "", sent: 1 });
  for (const [request, why] of [
    [{ insertComment: {} }, /use google-drive::comments::create/u],
    [{ addCommentReply: {} }, /use google-drive::replies::create/u],
    [{ updateCommentPost: {} }, /use google-drive::comments::update/u],
    [{ deleteComment: {} }, /use google-drive::comments::delete/u],
    [{ deleteCommentReply: {} }, /use google-drive::replies::delete/u],
    ...CHARTS.map(
      (kind) => [{ [kind]: {} }, /the numbers of another file/u] as const
    ),
    [{ createVideo: { id: "f1", source: "DRIVE" } }, /source YOUTUBE/u],
    [{ createVideo: { id: "f1", source: 2 } }, /source YOUTUBE/u],
    [{ createVideo: { id: "f1" } }, /source YOUTUBE/u],
    [
      { createImage: { url: ["https://example.com/a.png"] } },
      /url in Google's CreateImageRequest is an address as text/u,
    ],
    [
      {
        updatePageProperties: {
          pageProperties: {
            pageBackgroundFill: { stretchedPictureFill: { contentUrl: 1 } },
          },
        },
      },
      /contentUrl in Google's StretchedPictureFill is an address as text/u,
    ],
    [
      { updateTextStyle: { style: { link: { url: { a: 1 } } } } },
      /url in Google's Link is an address as text/u,
    ],
    [{ shareWithEveryone: {} }, /it takes no request …/u],
    [{ create_line: {} }, /it takes no request …/u],
    [{ createLine: {}, insertComment: {} }, /comments::create/u],
    [{ createLine: {}, deleteObject: {} }, /one key/u],
    [{}, /one key/u],
    [
      { createLine: { notify: true } },
      /no field … in Google's CreateLineRequest/u,
    ],
    [
      {
        updateTextStyle: {
          style: { link: { ping: true, url: "https://example.com" } },
        },
      },
      /no field … in Google's Link/u,
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { failure, sent } = await batch([{ deleteObject: {} }, request]);
    assert.match(failure, why);
    assert.equal(sent, 0);
  }
  const video = { id: "abcdefghijk", source: "YOUTUBE" };
  const shown = await batch([{ createVideo: video }]);
  assert.equal(shown.sent, 1);
});

test("a field a function does not take is refused without repeating it", async () => {
  const { run, sent } = slides();
  for (const [contract, input, why] of [
    [
      createImage,
      { page_id: "p", share: true, url: "https://example.com/a.png" },
      /it takes no field …/u,
    ],
    [
      styleText,
      { object_id: "p", style: { bold: true, notify: true } },
      /it takes no field style\.…/u,
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const result = await run(
      call(untyped(contract), { presentation_id: DECK, ...input })
    );
    assert.ok(result._tag === "Failure");
    assert.match(String(result.failure), why);
  }
  assert.equal(sent.length, 0);
});

test("commenting and publishing refuse, naming the function of google-drive that asks", async () => {
  const { run, sent } = slides();
  const comment = { presentation_id: DECK, text: "Look +ada@example.com" };
  const resolve = { comment_id: "c1", presentation_id: DECK, resolved: true };
  const publish = { presentation_id: DECK, published: true };
  for (const [refused, route] of [
    [await run(call(createComment, comment)), /comments::create/u],
    [await run(call(resolveComment, resolve)), /replies::create/u],
    [await run(call(publishPresentation, publish)), /revisions::update-any/u],
  ] as const) {
    assert.ok(
      refused._tag === "Failure" && refused.failure instanceof NeedsAnotherRoute
    );
    assert.match(refused.failure.route, route);
  }
  const lines = [
    await run(call(describeCreateComment, { arguments: comment })),
    await run(call(describeResolveComment, { arguments: resolve })),
    await run(call(describePublishPresentation, { arguments: publish })),
  ].map((line) => (line._tag === "Success" ? line.success.summary : ""));
  const deck = `the Google Slides with the id "${DECK}"`;
  assert.deepEqual(lines, [
    `Comment "Look +ada@example.com", naming "+ada@example.com" on ${deck}. As default account`,
    `Resolve the comment "c1" on ${deck}. As default account`,
    `PUBLISH to the web, for anyone, ${deck}. As default account`,
  ]);
  assert.equal(sent.length, 0);
});

test("whom a comment names is said with what is odd about it", async () => {
  const { run } = slides();
  const text = "Look +\u0430da@example.com";
  const lines = [
    await run(
      call(describeCreateComment, {
        arguments: { presentation_id: DECK, text },
      })
    ),
    await run(
      call(describeResolveComment, {
        arguments: {
          comment_id: "c1",
          presentation_id: DECK,
          reply: text,
          resolved: true,
        },
      })
    ),
  ].map((line) => (line._tag === "Success" ? line.success.summary : ""));
  for (const line of lines) {
    assert.match(
      line,
      /, naming "\+\u0430da@example\.com" \(CYRILLIC \u0430\)/u
    );
  }
});

test("each function says whom it acts for, and none that runs reaches others", () => {
  assert.deepEqual(
    handlers.flatMap(({ spec }) =>
      spec.readOnly === true || spec.onBehalf !== undefined ? [] : [spec.id]
    ),
    []
  );
  assert.deepEqual(thatAsk(handlers), []);
});

test("a batch resets only what it says, and names each field", async () => {
  const colored = {
    updateLineProperties: {
      fields: "lineFill.solidFill.color,weight",
      lineProperties: {
        lineFill: { solidFill: { color: { themeColor: "ACCENT1" } } },
      },
      objectId: "l1",
    },
  };
  const refused = await batch([colored]);
  assert.match(
    refused.failure,
    /updateLineProperties\.weight would go back to Google's default/u
  );
  assert.equal(refused.sent, 0);
  const all = await batch([
    { updateTextStyle: { fields: "*", objectId: "s1", style: { bold: true } } },
  ]);
  assert.match(all.failure, /updateTextStyle\.italic, .*would go back/u);
  assert.equal(all.sent, 0);
  assert.deepEqual(
    await batch([colored], { resets: ["updateLineProperties.weight"] }),
    { failure: "", sent: 1 }
  );
});

test("an empty outline or link is said to be reset", async () => {
  const requests = [
    {
      updateImageProperties: {
        fields: "outline,link",
        imageProperties: { link: {}, outline: {} },
        objectId: "i1",
      },
    },
  ];
  const refused = await batch(requests);
  assert.match(
    refused.failure,
    /updateImageProperties\.outline, updateImageProperties\.link would go back/u
  );
  assert.equal(refused.sent, 0);
  const resets = [
    "updateImageProperties.link",
    "updateImageProperties.outline",
  ];
  assert.deepEqual(await batch(requests, { resets }), { failure: "", sent: 1 });
});
