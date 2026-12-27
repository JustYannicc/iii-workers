// Every value in the lines a person approves is written out whole.
import assert from "node:assert/strict";

import { saidRaw } from "person-approval/testing";
import { test } from "vitest";

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "google-docs::comments::create": [
        {
          content: "Nice",
          document_id: "doc1",
          document_title: "Garden plans",
          end_index: 6,
          on_text: "Hello",
          start_index: 1,
        },
      ],
      "google-docs::comments::reply": [
        {
          comment_id: "c1",
          content: "Yes",
          document_id: "doc1",
          document_title: "Garden plans",
          thread_author: "Ada",
          thread_text: "Is this right?",
        },
      ],
      "google-docs::suggestions::create": [
        {
          document_id: "doc1",
          document_title: "Garden plans",
          requests: [
            {
              insertText: {
                location: {
                  index: 1,
                },
                text: "Road trip",
              },
            },
          ],
        },
      ],
    },
    held: {
      "google-docs::suggestions::accept summary":
        "what the edit changes, in the document's own words: it names nothing",
      "google-docs::suggestions::delete summary":
        "what the edit changes, in the document's own words: it names nothing",
      "google-docs::suggestions::reject summary":
        "what the edit changes, in the document's own words: it names nothing",
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
