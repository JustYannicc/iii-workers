import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  ServiceFailed,
  watchingListItems,
  watchingLists,
} from "../src/contracts.ts";
import { myList } from "../src/site.ts";
import {
  card,
  expectReadToFail,
  grid,
  member,
  open,
  pages,
} from "./storefront.ts";

test.each([
  ["unknown", "account_not_found"],
  ["disconnected", "sign_in_required"],
] as const)(
  "Connect stops both reads for %s before any tab opens",
  async (account, code) => {
    // The disconnected account still has a usable synthetic browser session.
    const h = await open();
    try {
      const named = await h.run(call(watchingLists, { account }));
      const read = await h.run(
        call(watchingListItems, { account, list: "my-list" })
      );
      for (const result of [named, read]) {
        assert.ok(
          result._tag === "Failure" && result.failure instanceof ServiceFailed
        );
        assert.equal(result.failure.code, code);
        assert.ok(result.failure.sign_in_url !== undefined);
      }
      assert.equal(h.tabs.count, 0);
      assert.deepEqual(h.seen, []);
    } finally {
      await h.close();
    }
  }
);

const item = card("One", "/one");
const other = member.replace("Viewer", "Other");
const readPage = grid("My List", item);

test.each([
  `<div hidden>${member}</div>${other}`,
  other + member,
  `<div hidden>${member}</div>`,
  `<div aria-hidden="true">${member}</div>`,
  member.replace("Viewer", ""),
  '<nav class="user-dropdown"></nav>',
  member + member,
  member.replace(
    "</nav>",
    '<span class="user-profile-name">Other</span></nav>'
  ),
])(
  "a configured viewer needs one unambiguous current name (%#)",
  async (menu) => {
    const h = await open(
      { ...pages, [myList]: readPage.replace(member, menu) },
      { home: "Viewer" }
    );
    try {
      await expectReadToFail(h, "sign_in_required");
    } finally {
      await h.close();
    }
  }
);

test("other names in the profile picker are not current viewers", async () => {
  const picker =
    '<div class="user-profiles-list"><span class="user-profile-name">Other</span></div>';
  const html = `${readPage.replace(
    "</nav>",
    `${picker}</nav>`
  )}<a href="/videos/login-story">Play</a>`;
  const h = await open({ [myList]: html }, { home: "Viewer" });
  try {
    const result = await h.run(call(watchingListItems, { list: "my-list" }));
    assert.ok(result._tag === "Success");
    assert.equal(result.success.entries[0]?.item.id, "/one");
  } finally {
    await h.close();
  }
});

const next = '<a class="js-load-more-link" href="/my-list?page=2">More</a>';
const broken = '<a class="js-load-more-link">More</a>';
test.each([
  `${member}<h1 class="collection-title">My List</h1>${grid("New Releases", item).replaceAll("h1", "h2")}`,
  grid("My List", "") + grid("New Releases", item),
  `${grid(
    "My List",
    ""
  )}<section class="collection-container"><ul class="js-load-more-items-container">${
    item
  }</ul></section>`,
  `${readPage}<h1 class="collection-title">New Releases</h1>`,
  grid("My List", item, broken),
  grid("My List", item, '<button class="js-load-more-link">More</button>'),
  grid("My List", item, next + broken),
  grid("My List", item, next + next),
  grid("My List", item, next + next.replace("page=2", "page=3")),
  grid("My List", item, next.replace("/my-list?page=2", "")),
  grid("My List", item, next.replace("page=2", "page=2#more")),
])(
  "ambiguous collections and malformed pagination fail the read (%#)",
  async (html) => {
    const h = await open({ ...pages, [myList]: html });
    try {
      await expectReadToFail(h, "unexpected");
    } finally {
      await h.close();
    }
  }
);
