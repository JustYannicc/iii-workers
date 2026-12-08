// Blog posts and inline comments, the hand-written functions beside pages: what they send and
// what they make of Confluence's answers, against the fake Confluence.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  createBlogPost,
  createInlineComment,
  createPage,
  getBlogPost,
  InputRefused,
  listBlogPosts,
  listInlineComments,
  resolveInlineComment,
  ServiceRefused,
  updateBlogPost,
} from "../src/contracts.ts";
import { ok, worker } from "./harness.ts";

await test("a blog post is written from text, listed by space key, read as text and updated", async () => {
  const { run, sent, confluence } = worker();
  const created = ok(
    await run(
      call(createBlogPost, {
        space: "ENG",
        text: "We shipped.\n\nThanks all.",
        title: "Release 2",
      })
    )
  );
  assert.equal(
    sent.at(-1)?.path,
    "/ex/confluence/cloud-1/wiki/api/v2/blogposts"
  );
  assert.deepEqual(sent.at(-1)?.body, {
    body: {
      representation: "storage",
      value: "<p>We shipped.</p><p>Thanks all.</p>",
    },
    spaceId: "65537",
    status: "current",
    title: "Release 2",
  });
  assert.equal(
    created.url,
    `https://example.atlassian.net/wiki/spaces/ENG/blog/${created.id}`
  );
  const listed = ok(await run(call(listBlogPosts, { space: "ENG" })));
  assert.deepEqual(
    listed.blogposts.map((each) => each.title),
    ["Release 2"]
  );
  assert.equal(sent.at(-1)?.query?.sort, "-created-date");
  const read = ok(await run(call(getBlogPost, { id: created.id })));
  assert.equal(read.text, "We shipped.\n\nThanks all.");
  // Only the title: the body is read and sent back as it was, at the next version.
  const renamed = ok(
    await run(call(updateBlogPost, { id: created.id, title: "Release 2.0" }))
  );
  assert.equal(renamed.version, 2);
  assert.equal(
    confluence.pages.get(created.id)?.body,
    "<p>We shipped.</p><p>Thanks all.</p>"
  );
  const stale = await run(
    call(updateBlogPost, { id: created.id, text: "x", title: "y", version: 1 })
  );
  assert.ok(
    stale._tag === "Failure" &&
      stale.failure instanceof ServiceRefused &&
      stale.failure.status === 409
  );
});

await test("an inline comment goes on the occurrence of the words asked for, and resolves", async () => {
  const { run, sent } = worker();
  const added = ok(
    await run(
      call(createInlineComment, {
        id: "1001",
        selection: "tell",
        text: "Who tells?",
      })
    )
  );
  // The page's text is read first, to count the words.
  assert.deepEqual(sent.at(-1)?.body, {
    body: { representation: "storage", value: "<p>Who tells?</p>" },
    inlineCommentProperties: {
      textSelection: "tell",
      textSelectionMatchCount: 1,
      textSelectionMatchIndex: 0,
    },
    pageId: "1001",
  });
  assert.equal(added.selection, "tell");
  assert.equal(added.resolution, "open");
  const resolved = ok(
    await run(
      call(resolveInlineComment, { comment_id: added.id, resolved: true })
    )
  );
  assert.equal(resolved.resolution, "resolved");
  assert.equal(resolved.text, "Who tells?");
  assert.deepEqual(sent.at(-1)?.body, {
    body: { representation: "storage", value: "<p>Who tells?</p>" },
    resolved: true,
    version: { number: 2 },
  });
  const open = ok(
    await run(call(listInlineComments, { id: "1001", resolution: ["open"] }))
  );
  assert.deepEqual(open.comments, []);
  const all = ok(await run(call(listInlineComments, { id: "1001" })));
  assert.deepEqual(
    all.comments.map((each) => [each.text, each.resolution]),
    [["Who tells?", "resolved"]]
  );
});

await test("an inline comment on words the page lacks, or an occurrence past the last, is refused unsent", async () => {
  const { run, sent } = worker();
  const missing = await run(
    call(createInlineComment, { id: "1001", selection: "nowhere", text: "x" })
  );
  assert.ok(
    missing._tag === "Failure" && missing.failure instanceof InputRefused
  );
  const past = await run(
    call(createInlineComment, {
      id: "1001",
      occurrence: 2,
      selection: "One",
      text: "x",
    })
  );
  assert.ok(past._tag === "Failure" && past.failure instanceof InputRefused);
  assert.ok(sent.every((each) => each.method === "GET"));
});

await test("an inline comment's occurrence counts as Confluence matches: a no-break space is not a space, code and placeholders not text", async () => {
  const { run, sent } = worker();
  const page = ok(
    await run(
      call(createPage, {
        space: "ENG",
        storage:
          '<p>Q3&nbsp;plan</p><ul><li>Q3 plan</li></ul><ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[Q3 plan]]></ac:plain-text-body></ac:structured-macro><p><ac:placeholder>Q3 plan</ac:placeholder></p><p>The Q3 plan, and the Q3 plan again.</p>',
        title: "Quarter",
      })
    )
  );
  ok(
    await run(
      call(createInlineComment, {
        id: page.id,
        occurrence: 2,
        selection: "Q3 plan",
        text: "This one.",
      })
    )
  );
  assert.deepEqual(sent.at(-1)?.body, {
    body: { representation: "storage", value: "<p>This one.</p>" },
    inlineCommentProperties: {
      textSelection: "Q3 plan",
      textSelectionMatchCount: 3,
      textSelectionMatchIndex: 1,
    },
    pageId: page.id,
  });
});
