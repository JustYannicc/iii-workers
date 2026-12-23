// What the page says of an account that ends.
import assert from "node:assert/strict";

import { test } from "vitest";

import { endsLine, renewWords, worksUntil } from "../ui/src/ends-words.ts";

const now = new Date("2027-03-10T12:00:00.000Z");
const ends = { at: "2027-03-23T12:00:00.000Z", latest: false, soon: true };

test("a row says the day, and that it is the latest when it may be sooner", () => {
  assert.equal(endsLine(ends, "Spotify", now), "Ends on 23 March.");
  assert.equal(
    endsLine({ ...ends, latest: true }, "npm", now),
    "Ends by 23 March."
  );
  assert.equal(
    endsLine({ ...ends, open_app: true }, "WhatsApp", now),
    "Open WhatsApp on your phone before 23 March, or it unlinks this server."
  );
});

test("an end far off is said only in the menu", () => {
  assert.equal(worksUntil(ends, now), undefined);
  assert.equal(worksUntil(undefined, now), undefined);
  assert.equal(
    worksUntil({ ...ends, soon: false }, now),
    "Works until 23 March."
  );
});

test("the action is named by how the account signs in", () => {
  assert.deepEqual(
    (["key", "sign_in", "link"] as const).map((how) => renewWords(how)),
    ["New key", "Sign in again", "Link again"]
  );
});
