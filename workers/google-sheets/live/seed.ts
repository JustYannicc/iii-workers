// The fake's spreadsheets at start: `personal` and `work` each have one of their own, both can
// open `shared-sheet`, and `budget-2026` carries developer metadata on a row and on its first tab.
import { book } from "./book.ts";
import type { Book } from "./book.ts";

const shared = book("Shared plan", [
  [
    "Plan",
    [
      ["Step", "Owner"],
      ["Draft", "Ada"],
    ],
  ],
]);
export const accounts: Record<string, Record<string, Book>> = {
  personal: {
    "budget-2026": book(
      "Budget 2026",
      [
        [
          "Sheet1",
          [
            ["Month", "Spent"],
            ["January", 120],
            ["February", 95.5],
          ],
        ],
        ["Notes and ideas", [["Remember the plants"]]],
      ],
      [
        {
          dimension: "ROWS",
          index: 1,
          metadataId: 1,
          metadataKey: "month",
          metadataValue: "january",
          sheetId: 0,
          visibility: "DOCUMENT",
        },
        {
          metadataId: 2,
          metadataKey: "source",
          sheetId: 0,
          visibility: "DOCUMENT",
        },
      ]
    ),
    "shared-sheet": shared,
  },
  work: {
    "shared-sheet": shared,
    "team-tracker": book("Team tracker", [
      [
        "Tasks",
        [
          ["Task", "Done"],
          ["Ship sheets", false],
        ],
      ],
    ]),
  },
};
