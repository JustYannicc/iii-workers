// The functions on a test worker, with connect standing in and a fake Jira behind it: what they
// send, what they make of Jira's answers, which site they pick, and what their wide events hold.
// No engine, no connect, no Atlassian.
import assert from "node:assert/strict";
import { test } from "node:test";

import { makeSiteLookup, SiteLookup, TenantLookup } from "atlassian";
import { Effect, Layer, Option } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { listAccounts, request } from "signalbox-connect/contracts";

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
import { served } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { fakeJira } from "./fake-jira.ts";
import type { FakeJira } from "./fake-jira.ts";

type Sent = typeof request.input.Type;

const worker = (
  options: {
    readonly sites?: number;
    readonly default_site?: string;
    /** The account is an API token rather than a sign-in. */
    readonly token?: boolean;
  } = {}
) => {
  const jira: FakeJira = fakeJira(options);
  const sent: Sent[] = [];
  const events: WideEvent[] = [];
  const looked: string[] = [];
  // Whether connect::accounts::list answers.
  const connectAnswers = { down: false };
  const connect = serve(
    implement(request, (input) =>
      Effect.sync(() => {
        sent.push(input);
        // A token may not list its sites: Atlassian refuses it.
        const answer =
          options.token === true &&
          input.path === "/oauth/token/accessible-resources"
            ? { body: { message: "Unauthorized" }, status: 401 }
            : jira.answer(input);
        return { account: input.account ?? "work", ...answer };
      })
    ),
    implement(listAccounts, () =>
      connectAnswers.down
        ? Effect.die("connect is away")
        : Effect.succeed({
            accounts: [
              {
                account: "work",
                connected_at: "2026-12-08T10:00:00.000Z",
                default: true,
                identity: { id: "u-1", name: "ada@example.com" },
                labels: [],
                scopes: [],
                service: "atlassian",
                services: ["jira"],
                sign_in_url: "https://engine.example.com/connect/start",
                status: "connected" as const,
                ...(options.token === true
                  ? { secret: "secret://JIRA_TOKEN" }
                  : {}),
              },
            ],
          })
    )
  );
  // The public tenant_info of the fake's sites, by host.
  // One cache across the test's calls, as one worker keeps it across invocations.
  const sites = Layer.mergeAll(
    Layer.succeed(SiteLookup, Effect.runSync(makeSiteLookup(service, "jira"))),
    Layer.succeed(TenantLookup, {
      cloudId: (host) =>
        Effect.sync(() => {
          looked.push(host);
          const site = jira.sites.find(
            (each) => each.url === `https://${host}`
          );
          return Option.fromNullishOr(site?.id);
        }),
    })
  );
  const layer = Layer.mergeAll(
    served.pipe(
      Layer.provide(sites),
      Layer.provide(
        settings.of({ default_site: options.default_site ?? "", page_size: 25 })
      )
    ),
    connect
  ).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(layer)));
  return { connectAnswers, events, jira, looked, run, sent };
};

const ok = <A>(
  result:
    | { _tag: "Success"; success: A }
    | { _tag: "Failure"; failure: unknown }
): A => {
  if (result._tag === "Failure") {
    assert.fail(`expected success, got ${String(result.failure)}`);
  }
  return result.success;
};

await test("the sites are the account's, and a call goes to the one site under its cloud id", async () => {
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

await test("a search answers each issue as a list shows it, with where to open it", async () => {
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

await test("a search pages with Jira's token and passes extra fields through", async () => {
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

await test("an issue reads with its description as text", async () => {
  const { run } = worker();
  const issue = ok(await run(call(getIssue, { key: "PROJ-1" })));
  assert.equal(issue.description, "The roof leaks.");
  assert.equal(issue.reporter?.name, "Ada Example");
  assert.deepEqual(issue.labels, []);
  assert.equal(issue.parent, null);
});

await test("creating an issue sends its fields in Jira's shape and answers where it is", async () => {
  const { run, sent } = worker();
  const created = ok(
    await run(
      call(createIssue, {
        assignee_id: "u-1",
        description: "First line\n\nSecond paragraph",
        fields: { customfield_10020: [{ id: "100" }] },
        issue_type: "Task",
        labels: ["roof"],
        priority: "High",
        project: "PROJ",
        summary: "Buy tiles",
      })
    )
  );
  assert.deepEqual(created, {
    id: "10002",
    key: "PROJ-2",
    url: "https://example.atlassian.net/browse/PROJ-2",
  });
  assert.deepEqual(sent.at(-1)?.body, {
    fields: {
      assignee: { accountId: "u-1" },
      customfield_10020: [{ id: "100" }],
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

await test("Jira's refusal of a create reaches the caller", async () => {
  const { run } = worker();
  const result = await run(
    call(createIssue, { issue_type: "Epic", project: "PROJ", summary: "x" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(result.failure.status, 400);
});

await test("an update sends only the fields given, and null unassigns", async () => {
  const { run, sent, jira } = worker();
  ok(
    await run(
      call(updateIssue, {
        assignee_id: null,
        key: "PROJ-1",
        labels: ["urgent"],
        summary: "Fix the whole roof",
      })
    )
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

await test("a transition is found by the status it moves to, and carries its comment", async () => {
  const { run, sent, jira } = worker();
  const moved = ok(
    await run(
      call(transitionIssue, {
        comment: "Done, tiles in.",
        key: "PROJ-1",
        to: "done",
      })
    )
  );
  assert.deepEqual(moved, {
    key: "PROJ-1",
    transition: { id: "21", name: "Finish", to: "Done" },
  });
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

await test("a transition the issue does not offer fails naming the ones it does", async () => {
  const { run, sent } = worker();
  const result = await run(
    call(transitionIssue, { key: "PROJ-1", to: "Archived" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ChoiceNotFound
  );
  assert.match(result.failure.message, /Finish \(to Done\)/u);
  assert.ok(sent.every((each) => each.method === "GET"));
  const listed = ok(await run(call(listTransitions, { key: "PROJ-1" })));
  assert.equal(listed.transitions.length, 3);
});

await test("comments are added, listed newest first, changed and deleted", async () => {
  const { run } = worker();
  const first = ok(
    await run(call(createComment, { key: "PROJ-1", text: "First" }))
  );
  ok(await run(call(createComment, { key: "PROJ-1", text: "Second" })));
  assert.equal(first.text, "First");
  const listed = ok(await run(call(listComments, { key: "PROJ-1", limit: 1 })));
  assert.deepEqual(
    listed.comments.map((each) => each.text),
    ["Second"]
  );
  assert.equal(listed.next_start_at, 1);
  const changed = ok(
    await run(
      call(updateComment, { id: first.id, key: "PROJ-1", text: "First, fixed" })
    )
  );
  assert.equal(changed.text, "First, fixed");
  ok(await run(call(deleteComment, { id: first.id, key: "PROJ-1" })));
  const after = ok(await run(call(listComments, { key: "PROJ-1" })));
  assert.deepEqual(
    after.comments.map((each) => each.text),
    ["Second"]
  );
  assert.equal(after.next_start_at, null);
});

await test("deleting an issue sends deleteSubtasks and the issue is gone", async () => {
  const { run, sent } = worker();
  assert.deepEqual(ok(await run(call(deleteIssue, { key: "PROJ-1" }))), {
    key: "PROJ-1",
  });
  assert.deepEqual(sent.at(-1)?.query, { deleteSubtasks: "false" });
  const result = await run(call(getIssue, { key: "PROJ-1" }));
  assert.ok(
    result._tag === "Failure" &&
      result.failure instanceof ServiceRefused &&
      result.failure.status === 404
  );
});

await test("create metadata: the project's types, and a type's fields by its name", async () => {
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
  });
  const unknown = await run(
    call(listCreateFields, { issue_type: "Epic", project: "PROJ" })
  );
  assert.ok(
    unknown._tag === "Failure" && unknown.failure instanceof ChoiceNotFound
  );
});

await test("projects and people are found", async () => {
  const { run } = worker();
  const projects = ok(await run(call(listProjects, { query: "proj" })));
  assert.deepEqual(projects, {
    next_start_at: null,
    projects: [{ id: "10000", key: "PROJ", name: "Project", type: "software" }],
  });
  const users = ok(await run(call(searchUsers, { query: "ada" })));
  assert.deepEqual(users.users, [
    { account_id: "u-1", active: true, name: "Ada Example" },
  ]);
});

await test("with several sites a call names one, or the default_site setting picks it", async () => {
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

await test("a key that is not a key never becomes part of an address", async () => {
  const { run, sent } = worker();
  const result = await run(call(getIssue, { key: "../myself" }));
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

await test("wide events carry keys and the site, never an issue's or a comment's text", async () => {
  const { run, events } = worker();
  ok(
    await run(
      call(createIssue, {
        description: "Secret plans",
        issue_type: "Task",
        project: "PROJ",
        summary: "Private summary",
      })
    )
  );
  ok(await run(call(createComment, { key: "PROJ-2", text: "Hidden words" })));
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

await test("an API token account serves the same functions: its site by name, never a site list", async () => {
  const unnamed = worker({ token: true });
  const refused = await unnamed.run(call(getIssue, { key: "PROJ-1" }));
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof SiteNotFound
  );
  assert.match(refused.failure.message, /API token/u);
  assert.deepEqual(unnamed.sent, []);

  const { run, sent, looked } = worker({ token: true });
  const issue = ok(
    await run(call(getIssue, { key: "PROJ-1", site: "example" }))
  );
  assert.equal(issue.url, "https://example.atlassian.net/browse/PROJ-1");
  assert.deepEqual(looked, ["example.atlassian.net"]);
  assert.deepEqual(
    sent.map((each) => each.path),
    ["/ex/jira/cloud-1/rest/api/3/issue/PROJ-1"]
  );
  ok(
    await run(
      call(createComment, {
        key: "PROJ-1",
        site: "example.atlassian.net",
        text: "Same function",
      })
    )
  );
  // The cloud id was kept for the second call.
  assert.equal(looked.length, 1);

  const preferring = worker({ default_site: "example", token: true });
  ok(await preferring.run(call(getIssue, { key: "PROJ-1" })));
  const unknown = await preferring.run(
    call(getIssue, { key: "PROJ-1", site: "elsewhere" })
  );
  assert.ok(
    unknown._tag === "Failure" && unknown.failure instanceof SiteNotFound
  );
});

await test("a token account lists the default_site as its site, and nothing without one", async () => {
  const bare = worker({ token: true });
  assert.deepEqual(ok(await bare.run(call(listSites, {}))), { sites: [] });
  const preferring = worker({ default_site: "example", token: true });
  assert.deepEqual(ok(await preferring.run(call(listSites, {}))), {
    sites: [
      { id: "cloud-1", name: "example", url: "https://example.atlassian.net" },
    ],
  });
  assert.deepEqual(bare.sent, []);
  assert.deepEqual(preferring.sent, []);
});

await test("connect not answering fails the call and is not remembered: a token never lists sites", async () => {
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
