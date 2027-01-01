// The hand-written functions on a test worker, with connect standing in and a fake Confluence
// behind it: what they send, what they make of Confluence's answers, and what their wide events
// hold. No engine, no connect, no Atlassian.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  createBlogPost,
  createComment,
  createPage,
  deletePage,
  getBlogPost,
  getPage,
  listComments,
  listPages,
  listSites,
  listSpaces,
  searchContent,
  ServiceRefused,
  SpaceNotFound,
  updatePage,
} from "../src/contracts.ts";
import { matchText, storageToText, textToStorage } from "../src/storage.ts";
import { ok, worker } from "./harness.ts";

test("storage format reads as text, and text writes as escaped paragraphs", () => {
  assert.equal(
    storageToText(
      '<h1>Plan</h1><p>Ship &amp; tell&#33; &#99999999;</p><ul><li>One</li><li>Two</li></ul><ac:structured-macro ac:name="info"><ac:parameter ac:name="title">Hidden</ac:parameter><ac:rich-text-body><p>Kept</p></ac:rich-text-body></ac:structured-macro>'
    ),
    "Plan\n\nShip & tell! &#99999999;\n\n- One\n- Two\n\nKept"
  );
  assert.equal(
    textToStorage("a < b\nnext\n\nSecond"),
    "<p>a &lt; b<br />next</p><p>Second</p>"
  );
});

test("the sites are the account's, and calls go under the site's wiki prefix", async () => {
  const { run, sent } = worker();
  assert.deepEqual(ok(await run(call(listSites, {}))), {
    sites: [
      { id: "cloud-1", name: "example", url: "https://example.atlassian.net" },
    ],
  });
  ok(await run(call(listSpaces, {})));
  assert.equal(sent.at(-1)?.path, "/ex/confluence/cloud-1/wiki/api/v2/spaces");
});

test("a search answers titles and excerpts without Confluence's highlight marks", async () => {
  const { run, sent } = worker();
  const found = ok(
    await run(call(searchContent, { cql: 'text ~ "release" AND type = page' }))
  );
  assert.equal(
    sent.at(-1)?.path,
    "/ex/confluence/cloud-1/wiki/rest/api/search"
  );
  assert.deepEqual(found, {
    next_cursor: null,
    results: [
      {
        excerpt: "Ship & tell.",
        id: "1001",
        last_modified: "2026-12-08T10:00:00.000Z",
        space: "Engineering",
        title: "Release plan",
        type: "page",
        url: "https://example.atlassian.net/wiki/spaces/ENG/pages/1001",
      },
    ],
  });
});

test("a title a search answers keeps what looks like a tag, since it is part of the name", async () => {
  const { confluence, run } = worker();
  const page = confluence.pages.get("1001");
  assert.ok(page);
  page.title = "Plan <draft> &amp; budget";
  const { results } = ok(await run(call(searchContent, { cql: "id = 1001" })));
  assert.equal(results[0]?.title, "Plan <draft> & budget");
});

test("a page reads with its body as text and as storage", async () => {
  const { run } = worker();
  const page = ok(await run(call(getPage, { id: "1001" })));
  assert.equal(page.title, "Release plan");
  assert.equal(page.text, "Plan\n\nShip & tell.\n\n- One\n- Two");
  assert.match(page.storage ?? "", /^<h1>Plan<\/h1>/u);
  assert.equal(page.version, 1);
  assert.equal(
    page.url,
    "https://example.atlassian.net/wiki/spaces/ENG/pages/1001"
  );
});

test("a page or a post asked for one way comes that way alone, with all the rest", async () => {
  const { approved, run } = worker();
  const both = ok(await run(call(getPage, { id: "1001" })));
  const { storage, ...asText } = both;
  const { text, ...asStorage } = both;
  assert.ok(storage !== undefined && text !== undefined);
  const at = { id: "1001" };
  assert.deepEqual(
    ok(await run(call(getPage, { ...at, body: "text" }))),
    asText
  );
  assert.deepEqual(
    ok(await run(call(getPage, { ...at, body: "storage" }))),
    asStorage
  );
  const { id } = ok(
    await approved(createBlogPost, {
      names: { space: "Engineering" },
      space: "ENG",
      text: "We shipped.",
      title: "News",
    })
  );
  const post = ok(await run(call(getBlogPost, { body: "text", id })));
  assert.deepEqual([post.text, post.storage], ["We shipped.", undefined]);
});

test("pages are listed by space key, which becomes the space's id", async () => {
  const { run, sent } = worker();
  const listed = ok(await run(call(listPages, { space: "ENG" })));
  assert.deepEqual(
    listed.pages.map((each) => each.title),
    ["Release plan"]
  );
  assert.deepEqual(sent.at(-1)?.query, {
    limit: "25",
    "space-id": "65537",
    status: "current",
  });
  const missing = await run(call(listPages, { space: "NOPE" }));
  assert.ok(
    missing._tag === "Failure" && missing.failure instanceof SpaceNotFound
  );
});

test("a page is created from text, updated at the next version, and trashed", async () => {
  const { approved, confluence, run, sent } = worker();
  const created = ok(
    await approved(createPage, {
      names: { parent: "Release plan", space: "Engineering" },
      parent_id: "1001",
      space: "ENG",
      text: "First\n\nSecond",
      title: "Notes",
    })
  );
  assert.equal(created.version, 1);
  assert.equal(created.parent_id, "1001");
  assert.deepEqual(sent.at(-1)?.body, {
    body: { representation: "storage", value: "<p>First</p><p>Second</p>" },
    parentId: "1001",
    spaceId: "65537",
    status: "current",
    title: "Notes",
  });
  // Only the title: the body is read and sent back as it was, and the old title comes back.
  const renamed = ok(
    await approved(updatePage, {
      names: { space: "Engineering", status: "current", title: "Notes" },
      id: created.id,
      title: "Meeting notes",
    })
  );
  assert.equal(renamed.version, 2);
  assert.equal(
    confluence.pages.get(created.id)?.body,
    "<p>First</p><p>Second</p>"
  );
  // A version the page has moved past is Confluence's 409.
  const stale = await approved(updatePage, {
    names: {
      formatting: [],
      space: "Engineering",
      status: "current",
      title: "Meeting notes",
    },
    id: created.id,
    text: "x",
    title: "y",
    version: 1,
  });
  assert.ok(
    stale._tag === "Failure" &&
      stale.failure instanceof ServiceRefused &&
      stale.failure.status === 409
  );
  ok(
    await approved(deletePage, {
      names: { space: "Engineering", title: "Meeting notes", under: "0" },
      id: created.id,
    })
  );
  // One in the trash still reads, as such: bringing it back shows its text. Nowhere is a 404.
  const gone = ok(await run(call(getPage, { id: created.id })));
  assert.equal(gone.status, "trashed");
  const never = await run(call(getPage, { id: "9999" }));
  assert.ok(
    never._tag === "Failure" &&
      never.failure instanceof ServiceRefused &&
      never.failure.status === 404
  );
});

test("comments are added and read back as text", async () => {
  const { approved, run } = worker();
  const added = ok(
    await approved(createComment, {
      names: { space: "Engineering", title: "Release plan" },
      id: "1001",
      text: "Looks <good>",
    })
  );
  assert.equal(added.text, "Looks <good>");
  const listed = ok(await run(call(listComments, { id: "1001" })));
  assert.deepEqual(
    listed.comments.map((each) => each.text),
    ["Looks <good>"]
  );
  assert.equal(listed.comments[0]?.author_id, "u-1");
});

test("an API token account reads at its own site's address and never asks for a site list", async () => {
  const { run, sent, looked } = worker({ token: true });
  ok(await run(call(getPage, { id: "1001", site: "example" })));
  assert.deepEqual(looked, ["example.atlassian.net"]);
  assert.ok(
    sent.every((each) => each.path !== "/oauth/token/accessible-resources")
  );
  assert.ok(
    sent.every(
      ({ path, service: through }) =>
        through === "atlassian-token" && !path.startsWith("/ex/")
    )
  );
});

test("wide events carry ids and the site, never a page's title or body", async () => {
  const { approved, events } = worker();
  ok(
    await approved(createPage, {
      names: { space: "Engineering" },
      space: "ENG",
      text: "Secret body",
      title: "Private title",
    })
  );
  ok(
    await approved(createComment, {
      names: { space: "Engineering", title: "Release plan" },
      id: "1001",
      text: "Hidden words",
    })
  );
  const ours = () =>
    events.filter((event) => String(event.action).startsWith("confluence::"));
  await Effect.runPromise(
    waitFor("two confluence wide events", () => ours().length === 2, {
      seen: () => events.map((event) => event.action),
    })
  );
  const written = JSON.stringify(ours());
  for (const words of ["Secret body", "Private title", "Hidden words"]) {
    assert.ok(!written.includes(words), `${words} is on a wide event`);
  }
  assert.match(written, /"site":"cloud-1"/u);
});

test("code blocks, page links, list items, cells and tasks read as their text", () => {
  assert.equal(
    storageToText(
      '<p>Run:</p><ac:structured-macro ac:name="code"><ac:parameter ac:name="language">bash</ac:parameter><ac:plain-text-body><![CDATA[npm i && echo "a < b"]]></ac:plain-text-body></ac:structured-macro><p>See <ac:link><ri:page ri:content-title="The plan" /></ac:link> now</p><ul><li><p>One</p></li><li><p>Two</p></li></ul><ac:task-list><ac:task><ac:task-id>1</ac:task-id><ac:task-status>incomplete</ac:task-status><ac:task-body>Do x</ac:task-body></ac:task></ac:task-list><p>it&rsquo;s</p>'
    ),
    'Run:\n\nnpm i && echo "a < b"\n\nSee The plan now\n\n- One\n- Two\n\n[ ] Do x\n\nit\u2019s'
  );
  assert.equal(textToStorage("a\u001B[31mred"), "<p>a[31mred</p>");
});

test("an emoji reads as its character, else by its name, in a line and in a table", () => {
  const tick =
    '<ac:emoticon ac:emoji-fallback="✅" ac:emoji-id="2705" ac:emoji-shortname=":white_check_mark:" ac:name="tick" />';
  const cross =
    '<ac:emoticon ac:name="blue-star" ac:emoji-shortname=":x:" ac:emoji-id="274c" ac:emoji-fallback="❌" />';
  assert.equal(
    storageToText(
      `<table><tbody><tr><th>Build</th><td>${tick}</td></tr><tr><th>Docs</th><td><p>${cross}</p></td></tr></tbody></table>`
    ),
    "Build | ✅\nDocs | ❌"
  );
  const named =
    '<ac:emoticon ac:name="blue-star" ac:emoji-shortname=":our_logo:" ac:emoji-id="1f" />';
  const old = '<ac:emoticon ac:name="cross" />';
  assert.equal(
    storageToText(`<p>${named} a ${old}</p>`),
    ":our_logo: a :cross:"
  );
  assert.equal(matchText(`<p>Done ${tick}</p>`).trim(), "Done ✅");
});

/** A task as Confluence's editor writes it. */
const task = (status: string, body: string) =>
  `<ac:task>\n<ac:task-id>1</ac:task-id>\n<ac:task-status>${status}</ac:task-status>\n<ac:task-body>${body}</ac:task-body>\n</ac:task>`;

test("a task says whether it is done, and its status is none of the page's own words", () => {
  const list = `<ac:task-list>${task("complete", "<p>Pay</p>")}${task("incomplete", "<span>Call</span>")}</ac:task-list>`;
  assert.deepEqual(storageToText(list).split(/\n+/u), ["[x] Pay", "[ ] Call"]);
  assert.deepEqual(matchText(list).split(/\n+/u).filter(Boolean), [
    "Pay",
    "Call",
  ]);
});

test("a page without a parent goes to the top of the tree; storage is sent as given", async () => {
  const { approved, sent } = worker();
  ok(
    await approved(createPage, {
      names: { space: "Engineering" },
      space: "65537",
      storage: "<p><strong>Bold</strong></p>",
      title: "Top",
    })
  );
  assert.deepEqual(sent.at(-1)?.query, { "root-level": "true" });
  assert.deepEqual(sent.at(-1)?.body, {
    body: { representation: "storage", value: "<p><strong>Bold</strong></p>" },
    spaceId: "65537",
    status: "current",
    title: "Top",
  });
});

test("a body as both text and storage, or an update that changes nothing, is refused and nothing changes", async () => {
  const { approved, sent } = worker();
  const names = { space: "Engineering" };
  await assert.rejects(
    approved(createPage, {
      names,
      space: "ENG",
      storage: "<p>a</p>",
      text: "a",
      title: "Both",
    }),
    /not both/u
  );
  await assert.rejects(
    approved(updatePage, {
      id: "1001",
      names: { ...names, status: "current", title: "Release plan" },
    }),
    /nothing to change/u
  );
  assert.deepEqual(sent, []);
});

test("a search reads its next page by the cursor Confluence's next link carries", async () => {
  const { approved, run, sent } = worker();
  ok(
    await approved(createPage, {
      names: { space: "Engineering" },
      space: "ENG",
      text: "x",
      title: "Release notes",
    })
  );
  const first = ok(
    await run(call(searchContent, { cql: 'text ~ "release"', limit: 1 }))
  );
  assert.equal(first.results.length, 1);
  assert.equal(first.next_cursor, "1");
  const second = ok(
    await run(
      call(searchContent, { cql: 'text ~ "release"', cursor: "1", limit: 1 })
    )
  );
  assert.equal(sent.at(-1)?.query?.next, "true");
  assert.equal(second.results[0]?.title, "Release notes");
  assert.equal(second.next_cursor, null);
});

test("spaces are listed by key or by id", async () => {
  const { run } = worker();
  const byKey = ok(await run(call(listSpaces, { keys: ["ENG"] })));
  const byId = ok(await run(call(listSpaces, { keys: ["65537"] })));
  assert.deepEqual(byKey.spaces, byId.spaces);
  assert.equal(byId.spaces[0]?.key, "ENG");
});

test("spaces named by key and by id at once are looked up each way and merged", async () => {
  const { run, sent } = worker();
  const both = ok(
    await run(call(listSpaces, { keys: ["ENG", "65538", "65537"] }))
  );
  assert.deepEqual(both.spaces.map((space) => space.key).toSorted(), [
    "DOCS",
    "ENG",
  ]);
  // Confluence takes ids and keys as filters that must both hold: never both in one request.
  const asked = sent.slice(-2).map((each) => each.query);
  assert.ok(
    asked.every(
      (query) => !(query?.ids !== undefined && query.keys !== undefined)
    )
  );
  assert.deepEqual(
    asked
      .map((query) => query?.ids ?? query?.keys ?? "")
      .toSorted((a, b) => a.localeCompare(b)),
    ["65538,65537", "ENG"]
  );
  assert.equal(both.next_cursor, null);
});

test("inline macros, mentions, files and dates read in their line; table rows one per line", () => {
  assert.equal(
    storageToText(
      '<p>Status <ac:structured-macro ac:name="status"><ac:parameter ac:name="title">DONE</ac:parameter></ac:structured-macro> by <ac:link><ri:user ri:account-id="u-2" /></ac:link> on <time datetime="2026-12-08" />, see <ac:link><ri:attachment ri:filename="plan.pdf" /></ac:link> and <ac:structured-macro ac:name="jira"><ac:parameter ac:name="key">PROJ-1</ac:parameter></ac:structured-macro>.</p><table><tbody><tr><th>Owner</th><th>Due</th></tr><tr><td><p>Ada</p></td><td>Friday</td></tr></tbody></table><p>After</p>'
    ),
    "Status DONE by @u-2 on 2026-12-08, see plan.pdf and PROJ-1.\n\nOwner | Due\nAda | Friday\n\nAfter"
  );
});

test("a whitespace-only line parts paragraphs, and noncharacters are dropped", () => {
  assert.equal(
    textToStorage("One\n \t\nTwo\uFFFE\uFFFF"),
    "<p>One</p><p>Two</p>"
  );
});
