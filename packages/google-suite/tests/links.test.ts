// What the line says of where a link leads.
import assert from "node:assert/strict";

import { shown } from "person-approval/line";
import { test } from "vitest";

import { isOddLink, linkSaid } from "../src/links.ts";

test.each([
  "https://example.com/a?b=c",
  "example.com/a",
  "#gid=0&range=A1",
  "tel:+41441234567",
  "mailto:bo@example.com",
  "mailto:bo@example.com?subject=Hello",
  // An @ behind the host makes no mail address of it.
  "example.com/@ada/video/1",
  "example.com:80/@ada",
  "example.com?to=ada@example.org",
  "https://example.com/@ada",
  "#gid=0&range='a@b'!A1",
])("nothing is odd about %s", (link) => {
  assert.equal(isOddLink(link), false);
  assert.equal(shown(linkSaid(link)), `"${link}"`);
});

test("what is odd about an address is said, and all of the link", () => {
  assert.equal(
    shown(linkSaid("https://ex\u0430mple.com/a")),
    '"https://ex\u0430mple.com/a" (CYRILLIC \u0430)'
  );
  assert.equal(
    shown(linkSaid("mailto:bo@ex\u0430mple.com?subject=Hello")),
    '"mailto:bo@ex\u0430mple.com" (CYRILLIC \u0430) with "?subject=Hello"'
  );
  // Without its scheme it is judged with the one Google puts before it.
  assert.equal(
    shown(linkSaid("ex\u0430mple.com/@ada")),
    '"http://ex\u0430mple.com/@ada" (CYRILLIC \u0430)'
  );
  assert.match(
    // check-public: allow-next-line example.com with another letter, nobody's address
    shown(linkSaid("xn--exmple-4nf.com/@example.org")) ?? "",
    /READS AS "ex\u0430mple\.com", CYRILLIC \u0430/u
  );
  for (const link of [
    "example.org\\@example.com",
    "//example.org/@example.com",
    "microsoft-edge:https://example.com",
    "webcal:ex\u0430mple.com/a",
    "https:example.com",
  ]) {
    assert.ok(isOddLink(link), link);
  }
});
