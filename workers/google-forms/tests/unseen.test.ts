// Every value in the lines a person approves is written out whole.
import assert from "node:assert/strict";

import { saidRaw } from "person-approval/testing";
import { test } from "vitest";

test("every line writes out what a call puts into it", async () => {
  const { problems, untried } = await saidRaw({
    calls: {
      "google-forms::forms::batch-update-any": [
        {
          id: "quiz",
          published_now: true,
          requests: [
            {
              createItem: {
                item: {
                  description: "One word",
                  title: "Capital?",
                  questionItem: {
                    question: {
                      choiceQuestion: {
                        options: [
                          {
                            value: "a",
                          },
                          {
                            value: "b",
                          },
                        ],
                        type: "RADIO",
                      },
                    },
                  },
                },
                location: {
                  index: 0,
                },
              },
            },
          ],
          title_now: "Capitals",
        },
      ],
    },
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
});
