// Every link of an HTML or a text by where it leads, and those whose words name another place apart.
import assert from "node:assert/strict";

import { test } from "vitest";

import { apart } from "../src/led-said.ts";
import { ledToByHtml, ledToByText } from "../src/led-to.ts";

test("a link whose words name another place, or with an odd address, stands apart from the others", () => {
  assert.deepEqual(
    apart(
      ledToByHtml(
        [
          '<a href="https://a.example.net">report.pdf</a>',
          '<a href="sms:123">us</a>',
          '<a href="https://other.example.net">login.example.com</a>',
          '<a href="https://www.example.com">example.com</a>',
          '<a href="https://a.example.net">again</a>',
          "and https://b.example.net/x.",
        ].join(" ")
      )
    ),
    {
      named: [
        { place: "other.example.net", shownAs: ["login.example.com"] },
        { place: "OPENS AN APP: sms:123", shownAs: [] },
      ],
      others: ["a.example.net", "www.example.com", "b.example.net"],
    }
  );
});

test("a text's links are those a program makes itself, where a browser would go", () => {
  assert.deepEqual(
    ledToByText(
      "See (https://login.example.net@example.com/a) or www.example.org, not example.com"
    ),
    [
      // A name stands before the host.
      { isUnseen: true, place: "example.com" },
      { isUnseen: false, place: "www.example.org" },
    ]
  );
});
