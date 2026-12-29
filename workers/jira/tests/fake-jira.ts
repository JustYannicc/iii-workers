import type { Answer, Request } from "atlassian/stand-in";
// A stand-in for Jira Cloud's REST API v3 under api.atlassian.com, from Atlassian's published
// shapes: the sites an account reaches, issues with JQL search, create metadata, transitions,
// comments, projects and users, kept in memory. It answers what connect::request would pass on:
// a status and a parsed body. Tests use it through a stand-in for connect; stand-in.ts serves it
// over HTTP for a proof on an engine.
import { Option, Schema } from "effect";

import { fakeJiraMore } from "./fake-jira-more.ts";

interface StoredComment {
  body: unknown;
  readonly created: string;
  readonly id: string;
  jsdPublic?: unknown;
  /** A status Jira refuses a change of it with. */
  refuses?: number;
  updated: string;
  visibility?: unknown;
}
interface StoredIssue {
  readonly comments: StoredComment[];
  readonly fields: Record<string, unknown>;
  readonly id: string;
  readonly key: string;
}

const ME = { accountId: "u-1", displayName: "Ada Example" };
const WORKFLOW = [
  { category: "indeterminate", id: "11", name: "Start", to: "In Progress" },
  { category: "done", id: "21", name: "Finish", to: "Done" },
  { category: "new", id: "31", name: "Reopen", to: "To Do" },
];
const TYPES = [
  {
    description: "A piece of work.",
    id: "10001",
    name: "Task",
    subtask: false,
  },
  { description: "", id: "10002", name: "Bug", subtask: false },
  { id: "10003", name: "Sub-task", subtask: true },
];
const PROJECTS = [
  { id: "10000", key: "PROJ", name: "Project", projectTypeKey: "software" },
];
const CREATE_FIELDS = [
  {
    fieldId: "summary",
    hasDefaultValue: false,
    key: "summary",
    name: "Summary",
    required: true,
    schema: { system: "summary", type: "string" },
  },
  {
    allowedValues: [
      { id: "1", name: "High" },
      { id: "2", name: "Medium" },
    ],
    fieldId: "priority",
    hasDefaultValue: true,
    key: "priority",
    name: "Priority",
    required: false,
    schema: { type: "priority" },
  },
  {
    allowedValues: [{ id: "100", value: "Red" }],
    fieldId: "customfield_10020",
    hasDefaultValue: false,
    key: "customfield_10020",
    name: "Colour",
    required: false,
    schema: {
      custom: "com.atlassian.jira.plugin.system.customfieldtypes:multiselect",
      items: "option",
      type: "array",
    },
  },
];

const now = () => "2026-12-08T10:00:00.000+0000";
const ok = (body: unknown, status = 200): Answer => ({ body, status });
const empty: Answer = { body: null, status: 204 };
const refused = (status: number, message: string): Answer => ({
  body: { errorMessages: [message], errors: {} },
  status,
});
const invalid = (field: string, message: string): Answer => ({
  body: { errorMessages: [], errors: { [field]: message } },
  status: 400,
});

// Request bodies as Jira reads them; one that does not fit is Jira's 400.
const Fields = Schema.Record(Schema.String, Schema.Unknown);
const FieldsBody = Schema.Struct({
  fields: Schema.optionalKey(Fields),
  update: Schema.optionalKey(
    Schema.Struct({
      labels: Schema.optionalKey(
        Schema.Array(Schema.Record(Schema.String, Schema.String))
      ),
    })
  ),
});
const SearchBody = Schema.Struct({
  fields: Schema.optionalKey(Schema.Array(Schema.String)),
  jql: Schema.optionalKey(Schema.String),
  maxResults: Schema.optionalKey(Schema.Finite),
  nextPageToken: Schema.optionalKey(Schema.String),
});
const BulkBody = Schema.Struct({
  fields: Schema.optionalKey(Schema.Array(Schema.String)),
  issueIdsOrKeys: Schema.Array(Schema.String),
});
const TransitionBody = Schema.Struct({
  transition: Schema.optionalKey(
    Schema.Struct({ id: Schema.optionalKey(Schema.String) })
  ),
  update: Schema.optionalKey(
    Schema.Struct({
      comment: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ add: Schema.Struct({ body: Schema.Unknown }) })
        )
      ),
    })
  ),
});
const CommentBody = Schema.Struct({
  body: Schema.Unknown,
  properties: Schema.optionalKey(
    Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.Unknown }))
  ),
  visibility: Schema.optionalKey(Schema.Unknown),
});
/** Whether it is sent with the mark of an internal note. */
const isNote = ({ properties = [] }: typeof CommentBody.Type) =>
  properties.some(
    ({ key, value }) =>
      key === "sd.public.comment" &&
      JSON.stringify(value) === JSON.stringify({ internal: true })
  );
const Ref = Schema.Struct({
  accountId: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
});

const decode = <A>(schema: Schema.Codec<A, unknown>, body: unknown) =>
  Schema.decodeUnknownOption(schema)(body);

export interface FakeSite {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly scopes: readonly string[];
}
export interface FakeJira {
  readonly answer: (request: Request) => Answer;
  readonly issues: Map<string, StoredIssue>;
  /** The lists of keys Jira fails on when they are read together. */
  readonly away: Set<string>;
  readonly more: ReturnType<typeof fakeJiraMore>;
  readonly sites: readonly FakeSite[];
}

type Groups = Readonly<Record<string, string>>;
type Route = (request: Request, groups: Groups) => Answer;

const view = (
  issue: StoredIssue,
  wanted: string | readonly string[] | undefined
) => ({
  fields: Object.fromEntries(
    (wanted === undefined
      ? Object.keys(issue.fields)
      : [wanted].flat().flatMap((each) => each.split(","))
    ).flatMap((name) =>
      name in issue.fields ? [[name, issue.fields[name]]] : []
    )
  ),
  id: issue.id,
  key: issue.key,
  self: `https://api.atlassian.com/rest/api/3/issue/${issue.id}`,
});

const sitesFor = (count: number): FakeSite[] =>
  Array.from({ length: count }, (_, index) => {
    const name = index === 0 ? "example" : `example${index + 1}`;
    return {
      id: `cloud-${index + 1}`,
      name,
      scopes: ["read:jira-work", "write:jira-work", "read:jira-user"],
      url: `https://${name}.atlassian.net`,
    };
  });

const groupsOf = (match: RegExpExecArray): Groups =>
  Object.fromEntries(
    Object.entries(match.groups ?? {}).map(([name, value]) => [
      name,
      decodeURIComponent(value),
    ])
  );

const projects: Route = ({ query }) => {
  const found = PROJECTS.filter(
    (project) =>
      query?.query === undefined ||
      project.name.toLowerCase().includes(query.query.toLowerCase())
  );
  return ok({ isLast: true, startAt: 0, total: found.length, values: found });
};

export const fakeJira = (
  options: { readonly sites?: number } = {}
): FakeJira => {
  const sites = sitesFor(options.sites ?? 1);
  const issues = new Map<string, StoredIssue>();
  const away = new Set<string>();
  const extra = fakeJiraMore(issues);
  let next = 1;
  let nextComment = 100;

  const create = (fields: Record<string, unknown>) => {
    const issue: StoredIssue = {
      comments: [],
      fields: {
        created: now(),
        labels: [],
        priority: { name: "Medium" },
        project: { id: "10000", key: "PROJ", name: "Project" },
        reporter: ME,
        status: { name: "To Do", statusCategory: { key: "new" } },
        subtasks: [],
        updated: now(),
        ...fields,
      },
      id: String(10_000 + next),
      key: `PROJ-${next}`,
    };
    next += 1;
    issues.set(issue.key, issue);
    issues.set(issue.id, issue);
    return issue;
  };
  create({
    assignee: ME,
    description: {
      content: [
        {
          content: [{ text: "The roof leaks.", type: "text" }],
          type: "paragraph",
        },
      ],
      type: "doc",
      version: 1,
    },
    issuetype: { name: "Bug" },
    summary: "Fix the roof",
  });

  const comment = (body: unknown): StoredComment => {
    const added = {
      body,
      created: now(),
      id: String(nextComment),
      updated: now(),
    };
    nextComment += 1;
    return added;
  };

  const search: Route = ({ body }) => {
    const ask = Option.getOrUndefined(decode(SearchBody, body));
    if (ask === undefined || (ask.jql ?? "") === "") {
      return refused(400, "Unbounded JQL queries are not allowed here.");
    }
    const start = Number(ask.nextPageToken ?? "0");
    const size = ask.maxResults ?? 50;
    const found = [...new Set(issues.values())];
    const more = start + size < found.length;
    return ok({
      isLast: !more,
      issues: found
        .slice(start, start + size)
        .map((issue) => view(issue, ask.fields ?? ["id"])),
      ...(more ? { nextPageToken: String(start + size) } : {}),
    });
  };

  // One that isn't there is an error beside the others, never a refusal.
  const bulkFetch: Route = ({ body }) => {
    const ask = Option.getOrUndefined(decode(BulkBody, body));
    if (ask === undefined || ask.issueIdsOrKeys.length > 100) {
      return refused(400, "Between 1 and 100 issues.");
    }
    if (away.has(ask.issueIdsOrKeys.join(" "))) {
      return refused(503, "Jira is away.");
    }
    // Sorted by id, as Jira sends them; a moved one is kept under its old key too.
    const found = ask.issueIdsOrKeys
      .map((key) => issues.get(key))
      .toSorted((a, b) => Number(a?.id ?? 0) - Number(b?.id ?? 0));
    return ok({
      issueErrors: ask.issueIdsOrKeys.filter((key) => !issues.has(key)),
      issues: [...new Set(found)].flatMap((issue) =>
        issue === undefined ? [] : [view(issue, ask.fields)]
      ),
    });
  };

  const createIssue: Route = ({ body }) => {
    const fields =
      Option.getOrUndefined(decode(FieldsBody, body))?.fields ?? {};
    if (typeof fields.summary !== "string" || fields.summary === "") {
      return invalid("summary", "You must specify a summary of the issue.");
    }
    const type = Option.getOrUndefined(decode(Ref, fields.issuetype));
    const known = TYPES.find(
      (each) => each.id === type?.id || each.name === type?.name
    );
    if (known === undefined) {
      return invalid("issuetype", "Specify an issue type");
    }
    // Jira answers with the full objects for what a create names by key or id.
    const assignee = Option.getOrUndefined(decode(Ref, fields.assignee));
    const issue = create({
      ...fields,
      ...(assignee === undefined ? {} : { assignee: { ...ME, ...assignee } }),
      issuetype: { name: known.name },
      project: { id: "10000", key: "PROJ", name: "Project" },
    });
    return ok({ id: issue.id, key: issue.key, self: "" }, 201);
  };

  // A route under one issue, given the issue.
  const onIssue =
    (
      route: (issue: StoredIssue, request: Request, groups: Groups) => Answer
    ): Route =>
    (request, groups) => {
      const issue = issues.get(groups.issue ?? "");
      return issue === undefined
        ? refused(
            404,
            "Issue does not exist or you do not have permission to see it."
          )
        : route(issue, request, groups);
    };

  const updateIssue = onIssue((issue, { body }) => {
    const { fields = {}, update } =
      Option.getOrUndefined(decode(FieldsBody, body)) ?? {};
    Object.assign(issue.fields, fields, { updated: now() });
    for (const { add, remove } of update?.labels ?? []) {
      const has = Option.getOrElse(
        decode(Schema.Array(Schema.String), issue.fields.labels),
        () => []
      );
      issue.fields.labels = [
        ...has.filter((label) => label !== remove && label !== add),
        ...(add === undefined ? [] : [add]),
      ];
    }
    return empty;
  });

  const deleteIssue = onIssue((issue, { query }) => {
    const { subtasks } = issue.fields;
    if (
      Array.isArray(subtasks) &&
      subtasks.length > 0 &&
      query?.deleteSubtasks !== "true"
    ) {
      return refused(400, "The issue has subtasks.");
    }
    issues.delete(issue.key);
    issues.delete(issue.id);
    return empty;
  });

  const transitions = onIssue(() =>
    ok({
      transitions: WORKFLOW.map((each) => ({
        id: each.id,
        name: each.name,
        to: { name: each.to, statusCategory: { key: each.category } },
      })),
    })
  );

  const transition = onIssue((issue, { body }) => {
    const ask = Option.getOrUndefined(decode(TransitionBody, body));
    const step = WORKFLOW.find((each) => each.id === ask?.transition?.id);
    if (step === undefined) {
      return refused(400, "Transition id is not valid for this issue.");
    }
    issue.fields.status = {
      name: step.to,
      statusCategory: { key: step.category },
    };
    for (const added of ask?.update?.comment ?? []) {
      issue.comments.push(comment(added.add.body));
    }
    return empty;
  });

  const listComments = onIssue((issue, { query }) => {
    const start = Number(query?.startAt ?? "0");
    const size = Number(query?.maxResults ?? "50");
    const ordered =
      query?.orderBy === "-created"
        ? issue.comments.toReversed()
        : issue.comments;
    return ok({
      comments: ordered
        .slice(start, start + size)
        .map((each) => ({ ...each, author: ME })),
      maxResults: size,
      startAt: start,
      total: issue.comments.length,
    });
  });

  const addComment = onIssue((issue, { body }) => {
    const ask = Option.getOrUndefined(decode(CommentBody, body));
    if (ask === undefined) {
      return invalid("comment", "Comment body can not be empty!");
    }
    const added = {
      ...comment(ask.body),
      ...(isNote(ask) && { jsdPublic: false }),
    };
    issue.comments.push(added);
    return ok({ ...added, author: ME }, 201);
  });

  const onComment = (
    route: (
      issue: StoredIssue,
      found: StoredComment,
      request: Request
    ) => Answer
  ) =>
    onIssue((issue, request, groups) => {
      const found = issue.comments.find((each) => each.id === groups.comment);
      return found === undefined
        ? refused(404, "Can not find a comment for the id.")
        : route(issue, found, request);
    });

  const changeComment = onComment((_, found, { body }) => {
    if (found.refuses !== undefined) {
      return refused(found.refuses, "Not this way.");
    }
    const ask = Option.getOrUndefined(decode(CommentBody, body));
    if (ask === undefined) {
      return invalid("comment", "Comment body can not be empty!");
    }
    found.body = ask.body;
    // The stand-in stores the visibility it is sent.
    found.visibility = ask.visibility ?? null;
    found.updated = now();
    return ok({ ...found, author: ME });
  });

  const removeComment = onComment((issue, found) => {
    issue.comments.splice(issue.comments.indexOf(found), 1);
    return empty;
  });

  const ISSUE = String.raw`^\/issue\/(?<issue>[^/]+)`;
  const routes: readonly (readonly [string, RegExp, Route])[] = [
    ["POST", /^\/search\/jql$/u, search],
    ["POST", /^\/issue\/bulkfetch$/u, bulkFetch],
    ["POST", /^\/issue$/u, createIssue],
    [
      "GET",
      new RegExp(`${ISSUE}$`, "u"),
      onIssue((issue, { query }) => ok(view(issue, query?.fields))),
    ],
    ["PUT", new RegExp(`${ISSUE}$`, "u"), updateIssue],
    ["DELETE", new RegExp(`${ISSUE}$`, "u"), deleteIssue],
    [
      "GET",
      new RegExp(String.raw`${ISSUE}/comment/(?<comment>\d+)$`, "u"),
      onComment((_, found) => ok({ ...found, author: ME })),
    ],
    [
      "GET",
      /^\/user$/u,
      ({ query }) =>
        query?.accountId === "u-1"
          ? ok(ME)
          : ok({ accountId: query?.accountId, displayName: "Bentley Cook" }),
    ],
    ["GET", /^\/project\/(?:PROJ|10000)$/u, () => ok(PROJECTS[0])],
    [
      "GET",
      /^\/field$/u,
      () => ok(CREATE_FIELDS.map(({ key, name }) => ({ id: key, name }))),
    ],
    ["GET", new RegExp(`${ISSUE}/transitions$`, "u"), transitions],
    ["POST", new RegExp(`${ISSUE}/transitions$`, "u"), transition],
    ["GET", new RegExp(`${ISSUE}/comment$`, "u"), listComments],
    ["POST", new RegExp(`${ISSUE}/comment$`, "u"), addComment],
    [
      "GET",
      new RegExp(String.raw`${ISSUE}/comment/(?<comment>\d+)$`, "u"),
      onComment((_, found) => ok({ ...found, author: ME })),
    ],
    [
      "PUT",
      new RegExp(String.raw`${ISSUE}/comment/(?<comment>\d+)$`, "u"),
      changeComment,
    ],
    [
      "DELETE",
      new RegExp(String.raw`${ISSUE}/comment/(?<comment>\d+)$`, "u"),
      removeComment,
    ],
    ["GET", /^\/project\/search$/u, projects],
    [
      "GET",
      /^\/issue\/createmeta\/PROJ\/issuetypes$/u,
      () => ok({ issueTypes: TYPES, startAt: 0, total: TYPES.length }),
    ],
    [
      "GET",
      /^\/issue\/createmeta\/PROJ\/issuetypes\/\d+$/u,
      () => ok({ fields: CREATE_FIELDS, startAt: 0, total: 3 }),
    ],
    [
      "GET",
      /^\/user\/search$/u,
      () => ok([{ ...ME, accountType: "atlassian", active: true }]),
    ],
    [
      "GET",
      /^\/myself$/u,
      () => ok({ ...ME, emailAddress: "ada@example.com" }),
    ],
  ];

  const answer = (request: Request): Answer => {
    if (request.path === "/oauth/token/accessible-resources") {
      return ok(sites.map((site) => ({ ...site, avatarUrl: "" })));
    }
    const at = /^\/ex\/jira\/(?<site>[^/]+)(?<under>\/.*)$/u.exec(request.path);
    const site = decodeURIComponent(at?.groups?.site ?? "");
    if (!sites.some((each) => each.id === site)) {
      return refused(404, `No route for ${request.path}`);
    }
    const under = at?.groups?.under ?? "";
    const answered = extra.answer(request, under);
    if (answered !== undefined) {
      return answered;
    }
    const rest =
      /^\/rest\/api\/3(?<rest>\/.*)$/u.exec(under)?.groups?.rest ?? "";
    for (const [method, pattern, route] of routes) {
      const match = pattern.exec(rest);
      if (method === request.method && match !== null) {
        return route(request, groupsOf(match));
      }
    }
    return refused(404, `No route for ${request.method} ${rest}`);
  };

  return { answer, away, issues, more: extra, sites };
};
