// Blog posts and inline comments, the hand-written functions beside pages: what they send and
// what they make of Confluence's answers, against the fake Confluence.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved } from "atlassian";
import { call } from "iii-effect";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import {
  apiUpdateBlogPost,
  apiUpdatePage,
  createBlogPost,
  createDraft,
  createInlineComment,
  deletePage,
  getBlogPost,
  getPage,
  InputRefused,
  listBlogPosts,
  listInlineComments,
  renameBlogPost,
  resolveInlineComment,
  ServiceRefused,
  updateBlogPost,
  updatePage,
} from "../src/contracts.ts";
import { updatePageAsked } from "../src/contracts/asked.ts";
import { joined } from "./examples.ts";
import { ok, worker } from "./harness.ts";
import { taking } from "./taking.ts";

test("a blog post is written from text, listed by space key, read as text and updated", async () => {
  const { approved, confluence, run, sent } = worker();
  const created = ok(
    await approved(createBlogPost, {
      names: { space: "Engineering" },
      space: "ENG",
      text: "We shipped.\n\nThanks all.",
      title: "Release 2",
    })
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
    await approved(updateBlogPost, {
      names: { space: "Engineering", status: "current", title: "Release 2" },
      id: created.id,
      title: "Release 2.0",
    })
  );
  assert.equal(renamed.version, 2);
  assert.equal(
    confluence.pages.get(created.id)?.body,
    "<p>We shipped.</p><p>Thanks all.</p>"
  );
  const stale = await approved(updateBlogPost, {
    names: {
      formatting: [],
      space: "Engineering",
      status: "current",
      title: "Release 2.0",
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
});

test("a post is renamed at its next version, with the text it has", async () => {
  const { approved, confluence, sent } = worker();
  const { id } = ok(
    await approved(createBlogPost, {
      names: { space: "Engineering" },
      space: "ENG",
      storage: "<h1>Shipped</h1>",
      title: "News",
    })
  );
  const renamed = ok(
    await approved(renameBlogPost, {
      id,
      names: { space: "Engineering", status: "current", title: "News" },
      title: "Good news",
    })
  );
  assert.deepEqual(renamed.before, { title: "News", version: 1 });
  assert.deepEqual(sent.at(-1)?.body, {
    body: { representation: "storage", value: "<h1>Shipped</h1>" },
    id,
    status: "current",
    title: "Good news",
    version: { number: 2 },
  });
  const post = confluence.pages.get(id);
  assert.ok(post);
  post.status = "trashed";
  const gone = await approved(renameBlogPost, {
    id,
    names: { space: "Engineering", status: "current", title: "Good news" },
    title: "News",
  });
  assert.equal(gone._tag, "Failure");
  assert.equal(confluence.pages.get(id)?.title, "Good news");
});

test("an inline comment goes on the occurrence of the words asked for, and resolves", async () => {
  const { approved, run, sent } = worker();
  const added = ok(
    await approved(createInlineComment, {
      names: { space: "Engineering", title: "Release plan" },
      id: "1001",
      selection: "tell",
      text: "Who tells?",
    })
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
    await approved(resolveInlineComment, {
      names: {
        author: "Ada Example",
        on: "Release plan",
        space: "Engineering",
        text: "Who tells?",
      },
      comment_id: added.id,
      resolved: true,
    })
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

test("an inline comment on words the page lacks, or an occurrence past the last, is refused unsent", async () => {
  const { approved, sent } = worker();
  const missing = await approved(createInlineComment, {
    names: { space: "Engineering", title: "Release plan" },
    id: "1001",
    selection: "nowhere",
    text: "x",
  });
  assert.ok(
    missing._tag === "Failure" && missing.failure instanceof InputRefused
  );
  const past = await approved(createInlineComment, {
    names: { space: "Engineering", title: "Release plan" },
    id: "1001",
    occurrence: 2,
    selection: "One",
    text: "x",
  });
  assert.ok(past._tag === "Failure" && past.failure instanceof InputRefused);
  assert.ok(sent.every((each) => each.method === "GET"));
});

test("an inline comment's occurrence counts as Confluence matches: a no-break space is not a space, code and placeholders not text", async () => {
  const { approved, confluence, sent } = worker();
  // Written by a person: a page with a placeholder is not one an agent can ask to make.
  const page = {
    attachments: [],
    body: '<p>Q3&nbsp;plan</p><ul><li>Q3 plan</li></ul><ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[Q3 plan]]></ac:plain-text-body></ac:structured-macro><p><ac:placeholder>Q3 plan</ac:placeholder></p><p>The Q3 plan, and the Q3 plan again.</p>',
    id: "2001",
    kind: "pages" as const,
    labels: [],
    parentId: null,
    spaceId: "65537",
    status: "current" as const,
    title: "Quarter",
    version: 1,
  };
  confluence.pages.set(page.id, page);
  ok(
    await approved(createInlineComment, {
      names: { space: "Engineering", title: "Quarter" },
      id: page.id,
      occurrence: 2,
      selection: "Q3 plan",
      text: "This one.",
    })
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

const MIND =
  '<p>Mind the beam, <ac:link><ri:user ri:account-id="u-1" /></ac:link></p>';
/** A worker with a draft on it that nobody has published, as an agent makes one without asking. */
const withDraft = async () => {
  const tested = worker();
  const { id } = ok(
    await tested.approved(createDraft, {
      space: "ENG",
      storage: MIND,
      title: "Attic",
    })
  );
  const read = ok(await tested.run(call(getPage, { id })));
  assert.deepEqual([read.status, read.storage], ["draft", MIND]);
  assert.deepEqual(read.formatting, ["1 mention"]);
  return { ...tested, id };
};
/** A whole new version of a page, which is also what publishes a draft or brings one back. */
const rewriting = (id: string, body: Given, names: Given, number = 1) => ({
  body: joined({ id, status: "current", version: { number } }, body),
  id: Number(id),
  names: joined({ space: "Engineering" }, names),
});
const stored = (value: string) => ({ representation: "storage", value });
const UPDATE = apiUpdatePage.id;

test("a draft is left alone by hand, and published whole with its text and whom it tells", async () => {
  const { approved, confluence, id, sent } = await withDraft();
  const names = { status: "draft", title: "Attic" };
  assert.match(
    updatePageAsked.shown({
      id,
      names: { ...names, space: "Engineering" },
      title: "The attic",
    }),
    /refused: This changes a page that is published only, and this one is draft: confluence::api::update-page publishes a draft/u
  );
  const body = { body: stored(MIND), title: "The attic" };
  const formatting = ["1 mention"];
  assert.match(
    functions.lineOf(
      UPDATE,
      rewriting(id, body, joined(names, { formatting }))
    ) ?? "",
    /^This will be refused: names\.stored/u
  );
  const shown = rewriting(
    id,
    body,
    joined(names, { formatting, people: ["Ada Example"], stored: MIND })
  );
  assert.equal(
    functions.lineOf(UPDATE, shown),
    `Publish the draft of the page "Attic" in "Engineering", mailing its watchers, in place of the ${MIND.length} characters it holds: text "Mind the beam, @Ada Example", titled "The attic", as version "1". It names "Ada Example". As default account`
  );
  ok(await approved(taking(apiUpdatePage), shown));
  assert.deepEqual(sent.at(-1)?.body, shown.body);
  assert.equal(confluence.pages.get(id)?.status, "current");
  assert.equal(confluence.pages.get(id)?.body, MIND);
});

test("a new text for a draft carries the one it replaces, so a colleague's is not lost", async () => {
  const { approved, confluence, id } = await withDraft();
  const page = confluence.pages.get(id);
  assert.ok(page);
  confluence.pages.set(id, { ...page, body: "<p>Theirs</p>" });
  const lost = await approved(
    taking(apiUpdatePage),
    rewriting(
      id,
      { body: stored("<p>Come up.</p>"), title: "Attic" },
      {
        formatting: [],
        status: "draft",
        stored: "<p>Mine</p>",
        title: "Attic",
      }
    )
  );
  assert.ok(
    lost._tag === "Failure" && lost.failure instanceof NotWhatWasApproved
  );
  assert.equal(lost.failure.what, "names.stored");
  assert.equal(confluence.pages.get(id)?.body, "<p>Theirs</p>");
  assert.equal(confluence.pages.get(id)?.status, "draft");
});

test("a new text needs the version it was made from, and never goes over a colleague's change", async () => {
  const { approved, confluence, sent } = worker();
  const names = {
    formatting: ["1 heading", "1 list"],
    space: "Engineering",
    status: "current",
    title: "Release plan",
  };
  const theirs = "<h1>Theirs</h1><ul><li>One</li></ul>";
  const change = { id: "1001", names, storage: "<p>Ship later.</p>" };
  assert.match(updatePageAsked.shown(change), /refused: version has to be/u);
  const page = confluence.pages.get("1001");
  assert.ok(page);
  confluence.pages.set("1001", { ...page, body: theirs, version: 9 });
  const stale = await approved(updatePage, { ...change, version: 1 });
  assert.ok(
    stale._tag === "Failure" &&
      stale.failure instanceof ServiceRefused &&
      stale.failure.status === 409
  );
  assert.equal(confluence.pages.get("1001")?.body, theirs);
  assert.equal(sent.at(-1)?.method, "PUT");
});

test("a page in the trash comes back with its old text only, which the person reads", async () => {
  const { approved, confluence, run } = worker();
  ok(
    await approved(deletePage, {
      id: "1001",
      names: { space: "Engineering", title: "Release plan", under: "0" },
    })
  );
  const read = ok(await run(call(getPage, { id: "1001" })));
  assert.equal(read.status, "trashed");
  const names = {
    status: "trashed",
    stored: read.storage ?? "",
    title: "Release plan",
  };
  assert.match(
    updatePageAsked.shown({
      id: "1001",
      names: { space: "Engineering", status: "trashed", title: "Release plan" },
      title: "Release plan 2",
    }),
    /refused: .* this one is trashed: confluence::api::update-page brings it back, with its old text and title/u
  );
  const back = rewriting(
    "1001",
    { body: stored(read.storage ?? ""), title: "Release plan" },
    names,
    (read.version ?? 0) + 1
  );
  for (const other of [
    { body: stored("<p>New</p>") },
    { title: "Release plan 2" },
  ]) {
    assert.match(
      functions.lineOf(UPDATE, {
        ...back,
        body: joined(back.body, other),
      }) ?? "",
      /comes back with its old text and title only/u
    );
  }
  assert.match(
    functions.lineOf(UPDATE, back) ?? "",
    /^Bring back from the trash the page "Release plan" in "Engineering", maybe at the top of its space, so more people may see it, .* with the text it holds "Plan/u
  );
  ok(await approved(taking(apiUpdatePage), back));
  assert.equal(confluence.pages.get("1001")?.status, "current");
});

test("a post in the trash is read and brought back, and one that is nowhere is a 404", async () => {
  const { approved, confluence, run, sent } = worker();
  const { id } = ok(
    await approved(createBlogPost, {
      names: { space: "Engineering" },
      space: "ENG",
      text: "We shipped.",
      title: "News",
    })
  );
  const post = confluence.pages.get(id);
  assert.ok(post);
  post.status = "trashed";
  const read = ok(await run(call(getBlogPost, { id })));
  assert.equal(read.status, "trashed");
  // Atlassian lists no status archived for a post, and the stand-in refuses what it does not list.
  assert.ok(sent.every(({ query }) => query?.status !== "archived"));
  ok(
    await approved(
      taking(apiUpdateBlogPost),
      rewriting(
        id,
        { body: stored(read.storage ?? ""), title: "News" },
        { status: "trashed", stored: read.storage ?? "", title: "News" },
        (read.version ?? 0) + 1
      )
    )
  );
  assert.equal(confluence.pages.get(id)?.status, "current");
  const never = await run(call(getBlogPost, { id: "9999" }));
  assert.ok(
    never._tag === "Failure" &&
      never.failure instanceof ServiceRefused &&
      never.failure.status === 404
  );
});
