// The functions on a test worker, with connect standing in and a fake Jira behind it: what they
// send, what they make of Jira's answers, which site they pick, and what their wide events hold.
// No engine, no connect, no Atlassian.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  ChoiceNotFound,
  createComment,
  createIssue,
  deleteComment,
  deleteIssue,
  getIssue,
  listComments,
  listCreateFields,
  listIssueTypes,
  listProjects,
  listSites,
  listTransitions,
  searchIssues,
  searchUsers,
  ServiceRefused,
  SiteNotFound,
  transitionIssue,
  updateComment,
  updateIssue,
} from "../src/contracts.ts";
import { textToAdf } from "../src/rich-text.ts";
import { ok, worker } from "./worker.ts";

const EVERYONE = "everyone who sees the issue";

test("the sites are the account's, and a call goes to the one site under its cloud id", async () => {
  const { run, sent } = worker();
  assert.deepEqual(ok(await run(call(listSites, { account: "work" }))), {
    sites: [
      { id: "cloud-1", name: "example", url: "https://example.atlassian.net" },
    ],
  });
  const found = ok(
    await run(call(searchIssues, { account: "work", jql: "project = PROJ" }))
  );
  assert.equal(found.issues[0]?.key, "PROJ-1");
  // The site list was kept: one more request, the search, under the site's prefix.
  assert.equal(sent.length, 2);
  assert.equal(sent[1]?.path, "/ex/jira/cloud-1/rest/api/3/search/jql");
  assert.equal(sent[1]?.method, "POST");
});

test("a search answers each issue as a list shows it, with where to open it", async () => {
  const { run } = worker();
  const found = ok(
    await run(call(searchIssues, { jql: "project = PROJ", limit: 10 }))
  );
  assert.deepEqual(found, {
    issues: [
      {
        assignee: { account_id: "u-1", name: "Ada Example" },
        created: "2026-12-08T10:00:00.000+0000",
        extra: {},
        id: "10001",
        issue_type: "Bug",
        key: "PROJ-1",
        priority: "Medium",
        project: { key: "PROJ", name: "Project" },
        status: "To Do",
        status_category: "new",
        summary: "Fix the roof",
        updated: "2026-12-08T10:00:00.000+0000",
        url: "https://example.atlassian.net/browse/PROJ-1",
      },
    ],
    next_page_token: null,
  });
});

test("a search pages with Jira's token and passes extra fields through", async () => {
  const { run, jira } = worker();
  for (const summary of ["Two", "Three"]) {
    jira.answer({
      body: { fields: { issuetype: { name: "Task" }, summary } },
      method: "POST",
      path: "/ex/jira/cloud-1/rest/api/3/issue",
    });
  }
  const first = ok(
    await run(
      call(searchIssues, {
        fields: ["labels"],
        jql: "project = PROJ",
        limit: 2,
      })
    )
  );
  assert.equal(first.issues.length, 2);
  assert.deepEqual(first.issues[0]?.extra, { labels: [] });
  assert.ok(first.next_page_token !== null);
  const second = ok(
    await run(
      call(searchIssues, {
        jql: "project = PROJ",
        limit: 2,
        page_token: first.next_page_token,
      })
    )
  );
  assert.deepEqual(
    second.issues.map((issue) => issue.key),
    ["PROJ-3"]
  );
  assert.equal(second.next_page_token, null);
});

test("an issue reads with its description as text", async () => {
  const { run } = worker();
  const issue = ok(await run(call(getIssue, { key: "PROJ-1" })));
  assert.equal(issue.description, "The roof leaks.");
  assert.equal(issue.reporter?.name, "Ada Example");
  assert.deepEqual(issue.labels, []);
  assert.equal(issue.parent, null);
});

test("creating an issue sends its fields in Jira's shape and answers where it is", async () => {
  const { approved, run, sent } = worker();
  const created = ok(
    await approved(createIssue, {
      names: {
        fields: ["Colour"],
        people: ["Ada Example"],
        project: "Project",
      },
      assignee_id: "u-1",
      description: "First line\n\nSecond paragraph",
      fields: { customfield_10020: [{ value: "Red" }] },
      issue_type: "Task",
      labels: ["roof"],
      priority: "High",
      project: "PROJ",
      summary: "Buy tiles",
    })
  );
  assert.deepEqual(created, {
    id: "10002",
    key: "PROJ-2",
    url: "https://example.atlassian.net/browse/PROJ-2",
  });
  assert.deepEqual(sent.at(-1)?.body, {
    fields: {
      assignee: { accountId: "u-1" },
      customfield_10020: [{ value: "Red" }],
      description: {
        content: [
          {
            content: [{ text: "First line", type: "text" }],
            type: "paragraph",
          },
          {
            content: [{ text: "Second paragraph", type: "text" }],
            type: "paragraph",
          },
        ],
        type: "doc",
        version: 1,
      },
      issuetype: { name: "Task" },
      labels: ["roof"],
      priority: { name: "High" },
      project: { key: "PROJ" },
      summary: "Buy tiles",
    },
  });
  const read = ok(await run(call(getIssue, { key: "PROJ-2" })));
  assert.equal(read.description, "First line\n\nSecond paragraph");
  assert.deepEqual(read.labels, ["roof"]);
});

test("Jira's refusal of a create reaches the caller", async () => {
  const { approved } = worker();
  const result = await approved(createIssue, {
    names: { project: "Project" },
    issue_type: "Epic",
    project: "PROJ",
    summary: "x",
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(result.failure.status, 400);
});

test("an update sends only the fields given, and null unassigns", async () => {
  const { approved, sent, jira } = worker();
  ok(
    await approved(updateIssue, {
      names: { dropped: [], issue: "Fix the roof" },
      assignee_id: null,
      key: "PROJ-1",
      labels: ["urgent"],
      summary: "Fix the whole roof",
    })
  );
  assert.deepEqual(sent.at(-1)?.body, {
    fields: {
      assignee: null,
      labels: ["urgent"],
      summary: "Fix the whole roof",
    },
  });
  assert.equal(sent.at(-1)?.method, "PUT");
  assert.equal(jira.issues.get("PROJ-1")?.fields.summary, "Fix the whole roof");
});

test("a transition is found by the status it moves to, and carries its comment", async () => {
  const { approved, sent, jira } = worker();
  const moved = ok(
    await approved(transitionIssue, {
      names: {
        issue: "Fix the roof",
        seenBy: EVERYONE,
        status: "Done",
        transition: "Finish",
      },
      comment: "Done, tiles in.",
      key: "PROJ-1",
      to: "done",
    })
  );
  const { before, ...rest } = moved;
  assert.deepEqual(rest, {
    key: "PROJ-1",
    transition: { id: "21", name: "Finish", to: "Done" },
  });
  assert.match(JSON.stringify(before), /"status":\{"name":"To Do"/u);
  assert.deepEqual(sent.at(-1)?.body, {
    transition: { id: "21" },
    update: {
      comment: [
        {
          add: {
            body: {
              content: [
                {
                  content: [{ text: "Done, tiles in.", type: "text" }],
                  type: "paragraph",
                },
              ],
              type: "doc",
              version: 1,
            },
          },
        },
      ],
    },
  });
  assert.deepEqual(jira.issues.get("PROJ-1")?.fields.status, {
    name: "Done",
    statusCategory: { key: "done" },
  });
});

test("a transition the issue does not offer fails naming the ones it does", async () => {
  const { approved, run, sent } = worker();
  const result = await approved(transitionIssue, {
    names: { issue: "Fix the roof", status: "Archived", transition: "Archive" },
    key: "PROJ-1",
    to: "Archived",
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ChoiceNotFound
  );
  assert.match(result.failure.message, /Finish \(21, to Done\)/u);
  assert.ok(sent.every((each) => each.method === "GET"));
  const listed = ok(await run(call(listTransitions, { key: "PROJ-1" })));
  assert.equal(listed.transitions.length, 3);
});

test("comments are added, listed newest first, changed and deleted", async () => {
  const { approved, run } = worker();
  const first = ok(
    await approved(createComment, {
      names: { issue: "Fix the roof", seenBy: EVERYONE },
      key: "PROJ-1",
      text: "First",
    })
  );
  ok(
    await approved(createComment, {
      names: { issue: "Fix the roof", seenBy: EVERYONE },
      key: "PROJ-1",
      text: "Second",
    })
  );
  assert.equal(first.text, "First");
  const listed = ok(await run(call(listComments, { key: "PROJ-1", limit: 1 })));
  assert.deepEqual(
    listed.comments.map((each) => each.text),
    ["Second"]
  );
  assert.equal(listed.next_start_at, 1);
  const changed = ok(
    await approved(updateComment, {
      names: {
        author: "Ada Example",
        issue: "Fix the roof",
        seenBy: EVERYONE,
        text: "First",
      },
      id: first.id,
      key: "PROJ-1",
      text: "First, fixed",
    })
  );
  assert.equal(changed.text, "First, fixed");
  // As it read, and as Jira had it, to put back.
  assert.deepEqual(changed.before, {
    text: "First",
    text_adf: textToAdf("First"),
  });
  ok(
    await approved(deleteComment, {
      names: {
        author: "Ada Example",
        issue: "Fix the roof",
        text: "First, fixed",
      },
      id: first.id,
      key: "PROJ-1",
    })
  );
  const after = ok(await run(call(listComments, { key: "PROJ-1" })));
  assert.deepEqual(
    after.comments.map((each) => each.text),
    ["Second"]
  );
  assert.equal(after.next_start_at, null);
});

test("deleting an issue sends deleteSubtasks and the issue is gone", async () => {
  const { approved, run, sent } = worker();
  assert.deepEqual(
    ok(
      await approved(deleteIssue, {
        names: { issue: "Fix the roof", subtasks: [] },
        key: "PROJ-1",
      })
    ),
    {
      key: "PROJ-1",
    }
  );
  assert.deepEqual(sent.at(-1)?.query, { deleteSubtasks: "false" });
  const result = await run(call(getIssue, { key: "PROJ-1" }));
  assert.ok(
    result._tag === "Failure" &&
      result.failure instanceof ServiceRefused &&
      result.failure.status === 404
  );
});

test("create metadata: the project's types, and a type's fields by its name", async () => {
  const { run } = worker();
  const types = ok(await run(call(listIssueTypes, { project: "PROJ" })));
  assert.deepEqual(types.issue_types[0], {
    description: "A piece of work.",
    id: "10001",
    name: "Task",
    subtask: false,
  });
  assert.equal(types.issue_types[1]?.description, null);
  const fields = ok(
    await run(call(listCreateFields, { issue_type: "task", project: "PROJ" }))
  );
  assert.deepEqual(fields.fields[2], {
    allowed_values: [{ id: "100", name: "Red" }],
    has_default: false,
    id: "customfield_10020",
    name: "Colour",
    required: false,
    type: "array of option",
    values_without_id: 0,
  });
  assert.equal(types.more, false);
  assert.equal(fields.more, false);
  const unknown = await run(
    call(listCreateFields, { issue_type: "Epic", project: "PROJ" })
  );
  assert.ok(
    unknown._tag === "Failure" && unknown.failure instanceof ChoiceNotFound
  );
});

test("projects and people are found", async () => {
  const { run } = worker();
  const projects = ok(await run(call(listProjects, { query: "proj" })));
  assert.deepEqual(projects, {
    next_start_at: null,
    projects: [{ id: "10000", key: "PROJ", name: "Project", type: "software" }],
  });
  const users = ok(await run(call(searchUsers, { query: "ada" })));
  assert.deepEqual(users, {
    next_start_at: null,
    users: [{ account_id: "u-1", active: true, name: "Ada Example" }],
  });
});

test("with several sites a call names one, or the default_site setting picks it", async () => {
  const several = worker({ sites: 2 });
  const unnamed = await several.run(call(getIssue, { key: "PROJ-1" }));
  assert.ok(
    unnamed._tag === "Failure" && unnamed.failure instanceof SiteNotFound
  );
  assert.match(unnamed.failure.message, /example, example2/u);
  const named = ok(
    await several.run(
      call(getIssue, { key: "PROJ-1", site: "example2.atlassian.net" })
    )
  );
  assert.equal(named.url, "https://example2.atlassian.net/browse/PROJ-1");
  const unknown = await several.run(
    call(getIssue, { key: "PROJ-1", site: "elsewhere" })
  );
  assert.ok(
    unknown._tag === "Failure" && unknown.failure instanceof SiteNotFound
  );

  const preferring = worker({ default_site: "cloud-2", sites: 2 });
  const issue = ok(await preferring.run(call(getIssue, { key: "PROJ-1" })));
  assert.equal(issue.url, "https://example2.atlassian.net/browse/PROJ-1");
});

test("a key that is not a key never becomes part of an address", async () => {
  const { run, sent } = worker();
  const result = await run(call(getIssue, { key: "../myself" }));
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

test("wide events carry keys and the site, never an issue's or a comment's text", async () => {
  const { approved, run, events } = worker();
  ok(
    await approved(createIssue, {
      names: { project: "Project" },
      description: "Secret plans",
      issue_type: "Task",
      project: "PROJ",
      summary: "Private summary",
    })
  );
  ok(
    await approved(createComment, {
      names: { issue: "Private summary", seenBy: EVERYONE },
      key: "PROJ-2",
      text: "Hidden words",
    })
  );
  ok(await run(call(getIssue, { key: "PROJ-2" })));
  const ours = () =>
    events.filter((event) => String(event.action).startsWith("jira::"));
  await Effect.runPromise(
    waitFor("three jira wide events", () => ours().length === 3, {
      seen: () => events.map((event) => event.action),
    })
  );
  const written = JSON.stringify(ours());
  for (const words of ["Secret plans", "Private summary", "Hidden words"]) {
    assert.ok(!written.includes(words), `${words} is on a wide event`);
  }
  assert.match(written, /"site":"cloud-1"/u);
  assert.match(written, /"issue":"PROJ-2"/u);
});

test("an API token account serves the same functions, at its own site's address", async () => {
  const { approved, run, sent, looked } = worker({ token: true });
  const issue = ok(await run(call(getIssue, { key: "PROJ-1" })));
  assert.equal(issue.url, "https://example.atlassian.net/browse/PROJ-1");
  assert.deepEqual(looked, ["example.atlassian.net"]);
  ok(
    await approved(createComment, {
      names: { issue: "Fix the roof", seenBy: EVERYONE },
      key: "PROJ-1",
      site: "example.atlassian.net",
      text: "Same function",
    })
  );
  // Never the path of a sign-in, nor its list of sites; the cloud id was kept for the second call.
  assert.ok(sent.every(({ path }) => path.startsWith("/rest/api/3/")));
  assert.deepEqual(
    new Set(sent.map((each) => each.service)),
    new Set(["atlassian-token"])
  );
  assert.equal(looked.length, 1);
  // The site by its cloud id too, and no other than the token's own.
  ok(await run(call(getIssue, { key: "PROJ-1", site: "cloud-1" })));
  const elsewhere = await run(
    call(getIssue, { key: "PROJ-1", site: "elsewhere" })
  );
  assert.ok(
    elsewhere._tag === "Failure" && elsewhere.failure instanceof SiteNotFound
  );
  assert.match(elsewhere.failure.message, /It reaches: example\./u);
});

test("a token account lists the site given with it, whatever default_site says", async () => {
  const { run, sent } = worker({ default_site: "elsewhere", token: true });
  assert.deepEqual(ok(await run(call(listSites, {}))), {
    sites: [
      { id: "cloud-1", name: "example", url: "https://example.atlassian.net" },
    ],
  });
  ok(await run(call(getIssue, { key: "PROJ-1" })));
  assert.equal(sent.length > 0, true);
});

test("with nothing connected the link leads to where a token is pasted", async () => {
  const { run } = worker({ none: true });
  const result = await run(call(getIssue, { key: "PROJ-1" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "AccountNotFound"
  );
  assert.match(result.failure.sign_in_url, /service=atlassian-token/u);
});

test("connect not answering fails the call and is not remembered: a token never lists sites", async () => {
  const { connectAnswers, run, sent } = worker({ token: true });
  connectAnswers.down = true;
  const away = await run(call(getIssue, { key: "PROJ-1", site: "example" }));
  assert.equal(away._tag, "Failure");
  connectAnswers.down = false;
  ok(await run(call(getIssue, { key: "PROJ-1", site: "example" })));
  assert.ok(
    sent.every((each) => each.path !== "/oauth/token/accessible-resources")
  );
});

test("without a default account a call fails with connect's AccountNotFound, which carries the link", async () => {
  const { run } = worker({ noDefault: true });
  const result = await run(call(getIssue, { key: "PROJ-1" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "AccountNotFound"
  );
  assert.match(result.failure.message, /name one: work/u);
  // Named, the same account works.
  ok(await run(call(getIssue, { account: "work", key: "PROJ-1" })));
});

test("a refused issue says which fields Jira objected to, by their ids and not in Jira's words", async () => {
  const { approved } = worker({
    instead: (request) =>
      request.method === "POST" && request.path.endsWith("/issue")
        ? {
            body: {
              errorMessages: [],
              errors: {
                customfield_10020: "Colour is required.",
                priority: "Priority 'High' is not valid",
              },
            },
            status: 400,
          }
        : undefined,
  });
  const result = await approved(createIssue, {
    issue_type: "Task",
    names: { project: "Project" },
    project: "PROJ",
    summary: "Buy tiles",
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(result.failure.fields, ["customfield_10020", "priority"]);
  assert.match(
    result.failure.message,
    /did not accept the request\. It objected to: customfield_10020, priority\.$/u
  );
  assert.doesNotMatch(result.failure.message, /Colour|High/u);
});
