import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";
import { check } from "web-sessions/contracts";

import {
  watchingListItems,
  watchingLists,
  watchingAddToList,
  watchingRemoveFromList,
  ServiceFailed,
} from "../src/contracts.ts";
import { web } from "../src/service.ts";
import { browse, myList, storefront, watching } from "../src/site.ts";
import {
  expectReadToFail,
  card,
  grid,
  guest,
  member,
  open,
  pages,
} from "./storefront.ts";

test("list discovery names both collections without opening a page or claiming item counts", async () => {
  const h = await open();
  try {
    const result = await h.run(call(watchingLists, {}));
    assert.ok(result._tag === "Success");
    assert.deepEqual(
      result.success.lists.map(({ id, editable }) => [id, editable]),
      [
        ["my-list", false],
        ["continue-watching", false],
      ]
    );
    assert.equal(result.success.account, "home");
    const [first] = result.success.lists;
    const pageOne = await h.run(call(watchingLists, { limit: 1 }));
    assert.ok(pageOne._tag === "Success");
    assert.deepEqual(pageOne.success.lists, [first]);
    assert.equal(pageOne.success.next_cursor, "1");
    const pageTwo = await h.run(call(watchingLists, { cursor: "1" }));
    assert.ok(pageTwo._tag === "Success");
    assert.deepEqual(pageTwo.success.lists, result.success.lists.slice(1));
    assert.equal(pageTwo.success.next_cursor, null);
    const refused = await h.run(call(watchingLists, { cursor: "2" }));
    assert.ok(
      refused._tag === "Failure" && refused.failure instanceof ServiceFailed
    );
    assert.equal(refused.failure.code, "refused");
    assert.equal(h.tabs.count, 0);
    assert.deepEqual(h.seen, []);
  } finally {
    await h.close();
  }
});

test.each([
  ["changed", "<h1>Moved</h1>"],
  ["gone", grid("Something else", "")],
])(
  "a list whose page is %s takes nothing from the other",
  async (_what, html) => {
    const h = await open({ ...pages, [watching]: html });
    try {
      const [named, mine, other] = await Promise.all([
        h.run(call(watchingLists, {})),
        h.run(call(watchingListItems, { list: "my-list" })),
        h.run(call(watchingListItems, { list: "continue-watching" })),
      ]);
      assert.ok(named._tag === "Success" && mine._tag === "Success");
      assert.equal(named.success.lists.length, 2);
      assert.equal(mine.success.entries[0]?.item.title, "home");
      assert.ok(
        other._tag === "Failure" && other.failure instanceof ServiceFailed
      );
      assert.equal(other.failure.code, "unexpected");
    } finally {
      await h.close();
    }
  }
);

test("the default and a second account see only their own items, in order, across pages", async () => {
  const h = await open(pages, { home: "Viewer" });
  try {
    const list = "my-list";
    const first = await h.run(call(watchingListItems, { list, limit: 1 }));
    const second = await h.run(
      call(watchingListItems, { account: "second", list })
    );
    assert.ok(first._tag === "Success" && second._tag === "Success");
    assert.deepEqual(first.success.entries, [
      {
        item: {
          account: "home",
          service: "dropout",
          kind: "show",
          id: "/sample",
          title: "home",
          plays_in: "Dropout",
          url: `${storefront}/sample`,
        },
      },
    ]);
    assert.equal(second.success.entries[0]?.item.title, "second");
    assert.equal(second.success.entries[0]?.item.account, "second");
    assert.deepEqual(
      h.seen.map(({ account }) => account),
      ["home", "second"]
    );
    const next = await h.run(
      call(watchingListItems, { list, cursor: first.success.next_cursor ?? "" })
    );
    assert.ok(next._tag === "Success");
    assert.equal(next.success.entries[0]?.item.kind, "video");
    assert.equal(next.success.entries[0]?.item.id, "/videos/next");
    const final = await h.run(
      call(watchingListItems, { list, cursor: next.success.next_cursor ?? "" })
    );
    assert.ok(final._tag === "Success");
    assert.equal(final.success.entries[0]?.item.title, "Final");
    assert.equal(final.success.next_cursor, null);
  } finally {
    await h.close();
  }
});

const signedInPage = (html: string) =>
  `<body class="site-background-color logged-in collections">${html}</body>`;
// What has arrived when loading stops inside the grid.
const cutOff = (items: string) =>
  signedInPage(grid("My List", items).split("</ul>", 1).join(""));
const moreLink = (path: string) =>
  `<a class="js-load-more-link" href="${path}?page=2">More</a>`;

test.each([
  ["my-list", myList, "My List"],
  ["continue-watching", watching, "Continue Watching"],
] as const)(
  "a signed-in viewer's %s with nothing in it is an empty list",
  async (list, path, name) => {
    const h = await open({ ...pages, [path]: signedInPage(grid(name, "")) });
    try {
      const result = await h.run(call(watchingListItems, { list }));
      assert.ok(result._tag === "Success");
      assert.deepEqual(result.success.entries, []);
      assert.equal(result.success.next_cursor, null);
    } finally {
      await h.close();
    }
  }
);

test.each([
  [
    "a first page that says there is more",
    "1:0",
    signedInPage(grid("My List", "", moreLink(myList))),
  ],
  ["a later page", "2:0", signedInPage(grid("My List", ""))],
  ["a place past the first card", "1:3", signedInPage(grid("My List", ""))],
  ["a page cut off inside its grid", "1:0", cutOff("")],
  [
    "a page with its cards outside the grid",
    "1:0",
    signedInPage(
      grid("My List", "").replace(
        "</ul>",
        `</ul><div>${card("Moved", "/moved")}</div>`
      )
    ),
  ],
] as const)(
  "no cards on %s is not an empty list",
  async (_what, cursor, html) => {
    const h = await open({
      ...pages,
      [myList]: html,
    });
    try {
      const result = await h.run(
        call(watchingListItems, { cursor, list: "my-list" })
      );
      assert.ok(
        result._tag === "Failure" && result.failure instanceof ServiceFailed
      );
      assert.equal(result.failure.code, "unexpected");
    } finally {
      await h.close();
    }
  }
);

test("a bare grid without the signed-in marker is inconclusive and an expired session requires sign-in", async () => {
  const h = await open();
  try {
    const input = { list: "continue-watching" };
    const empty = await h.run(call(watchingListItems, input));
    assert.ok(
      empty._tag === "Failure" && empty.failure instanceof ServiceFailed
    );
    assert.equal(empty.failure.code, "unexpected");
    h.signOut("home");
    const result = await h.run(call(watchingListItems, input));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ServiceFailed
    );
    assert.equal(result.failure.code, "sign_in_required");
    assert.ok(result.failure.sign_in_url !== undefined);
  } finally {
    await h.close();
  }
});

test.each([
  [member, "unexpected"],
  [grid("Continue Watching", ""), "unexpected"],
  [
    grid(
      "My List",
      card("One", "/one"),
      '<a class="js-load-more-link" href="/other?page=2">More</a>'
    ),
    "unexpected",
  ],
  [grid("My List", "<li>changed</li>"), "unexpected"],
  [cutOff(card("One", "/one")), "unexpected"],
  [grid("My List", card("One", "/one")).replace(member, ""), "unexpected"],
  [grid("My List", card("Away", "//elsewhere.invalid/media")), "unexpected"],
  [grid("My List", card("Wrong viewer", "/show")), "sign_in_required"],
  ['<input id="signin-password-input" type="password">', "sign_in_required"],
] as const)(
  "refuses an unrecognised or signed-out page (%#)",
  async (html, code) => {
    const h = await open(
      { [myList]: html },
      html.includes("Wrong viewer") ? { home: "Other" } : {}
    );
    try {
      const result = await h.run(call(watchingListItems, { list: "my-list" }));
      assert.ok(
        result._tag === "Failure" && result.failure instanceof ServiceFailed
      );
      assert.equal(result.failure.code, code);
    } finally {
      await h.close();
    }
  }
);

test("invalid list ids and cursors never reach a page", async () => {
  const h = await open();
  try {
    const result = await h.run(
      Effect.all([
        Effect.flip(call(watchingListItems, { list: "other" })),
        Effect.flip(
          call(watchingListItems, { list: "my-list", cursor: "-1:0" })
        ),
      ])
    );
    assert.ok(result._tag === "Success");
    assert.deepEqual(
      result.success.map(
        (error) => error instanceof ServiceFailed && error.code
      ),
      ["not_found", "refused"]
    );
    assert.deepEqual(h.seen, []);
  } finally {
    await h.close();
  }
});

test("list edits declare why they refuse and never open the site", async () => {
  const h = await open();
  try {
    for (const contract of [watchingAddToList, watchingRemoveFromList]) {
      assert.equal(contract.onBehalf, "nobody_else");
      assert.match(contract.refuses ?? "", /not implemented/u);
    }
    const input = { list: "my-list", item_id: "sample" };
    const results = await h.run(
      Effect.all([
        Effect.flip(call(watchingAddToList, input)),
        Effect.flip(call(watchingRemoveFromList, input)),
      ])
    );
    assert.ok(results._tag === "Success");
    assert.deepEqual(
      results.success.map(({ _tag }) => _tag),
      ["NotOffered", "NotOffered"]
    );
    assert.deepEqual(h.seen, []);
  } finally {
    await h.close();
  }
});

test.each([
  guest,
  '<form action="/login?next=/my-list"></form>',
  '<form action="https://watch.dropout.tv/login?next=/my-list"></form>',
  '<form action="https://watch.dropout.tv/login"></form>',
  '<a href="/login?next=/my-list">Sign in</a>',
  '<a href="https://watch.dropout.tv/login?next=/my-list">Sign in</a>',
  '<form action="/login"><input type="email"></form>',
  '<form id="login-form-email"><input id="signin-email-input"></form>',
  '<input id="signin-password-input" type="password">',
])("stale cards beside a guest marker fail the read (%#)", async (marker) => {
  const stale = grid("My List", card("Stale", "/stale")).replace(
    member,
    `<div hidden>${member}</div>`
  );
  const h = await open({ ...pages, [myList]: marker + stale });
  try {
    await expectReadToFail(h, "sign_in_required");
  } finally {
    await h.close();
  }
});

// What the storefront's body says: Browse and the profile picker for a viewer, any storefront page
// for a visitor, and the password reset page, which says neither.
const viewerBody = "site-background-color logged-in browse browse-index sites";
const pickerBody = "site-background-color logged-in profile-picker";
const visitorBody =
  "site-background-color logged-out browse browse-index sites";
test.each([
  ["connected", "Browse", `<body class="${viewerBody}">${member}</body>`],
  ["connected", "the picker", `<body class="${pickerBody}"></body>`],
  [
    "needs_person",
    "a visitor's Browse",
    `<body class="${visitorBody}">${guest}</body>`,
  ],
  [
    "needs_person",
    "a visitor's page with a menu and a list",
    `<body class="${visitorBody}">${grid("My List", card("Stale", "/stale"))}</body>`,
  ],
  [
    "needs_person",
    "a page saying both",
    `<body class="logged-in logged-out"></body>`,
  ],
  ["needs_person", "a page saying neither", "<body data-branded-login></body>"],
])("the account check answers %s on %s", async (state, _page, html) => {
  // Nothing saved and nothing watched: the answer may not depend on either list.
  const h = await open({
    [browse]: html,
    [myList]: grid("My List", ""),
    [watching]: grid("Continue Watching", ""),
  });
  try {
    const result = await h.run(call(check, { site: web.id, account: "home" }));
    assert.ok(result._tag === "Success");
    assert.equal(result.success.state, state);
    assert.deepEqual(
      h.seen.map(({ path }) => path),
      [browse]
    );
  } finally {
    await h.close();
  }
});
