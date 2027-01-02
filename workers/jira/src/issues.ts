// Issues: search, read, create, change, move along the workflow, delete. Each is one or two
// requests through connect under the site's REST prefix. Summaries, descriptions and comments
// never go on the wide event; keys, counts and the site do.
import { fromAdf, readable, textsAt } from "atlassian";
import { given } from "connect/service";
import { Effect, Predicate, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  ChangedSince,
  ChoiceNotFound,
  createIssue,
  deleteIssue,
  getIssue,
  IssueNotChanged,
  listTransitions,
  searchIssues,
  transitionIssue,
  updateIssue,
} from "./contracts.ts";
import type { Issue, IssueSummary } from "./contracts.ts";
import {
  createIssueAsked,
  deleteIssueAsked,
  transitionIssueAsked,
  updateIssueAsked,
} from "./contracts/asked.ts";
import { isId, personOf, User } from "./jira-shapes.ts";
import { keepsWhatIsThere } from "./keep.ts";
import { transitionsOf } from "./names/issues.ts";
import { textToAdf } from "./rich-text.ts";
import { service } from "./service.ts";
import { API, below, pageOf, siteOf } from "./site.ts";
import { transitionsCalled } from "./transition.ts";
import { unread } from "./unread.ts";

const LIST_FIELDS = [
  "summary",
  "status",
  "issuetype",
  "priority",
  "assignee",
  "project",
  "created",
  "updated",
];
const ISSUE_FIELDS = [
  ...LIST_FIELDS,
  "description",
  "reporter",
  "labels",
  "duedate",
  "parent",
  "subtasks",
];

const Named = Schema.NullOr(Schema.Struct({ name: Schema.String }));
const Person = Schema.NullOr(User);
const Keyed = Schema.Struct({ key: Schema.String });

// The fields this worker reads, as Jira gives them; a field not asked for is absent.
const Fields = Schema.Struct({
  assignee: Schema.optionalKey(Person),
  created: Schema.optionalKey(Schema.NullOr(Schema.String)),
  description: Schema.optionalKey(Schema.Unknown),
  duedate: Schema.optionalKey(Schema.NullOr(Schema.String)),
  issuetype: Schema.optionalKey(Named),
  labels: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  parent: Schema.optionalKey(Schema.NullOr(Keyed)),
  priority: Schema.optionalKey(Named),
  project: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ key: Schema.String, name: Schema.String }))
  ),
  reporter: Schema.optionalKey(Person),
  status: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        name: Schema.String,
        statusCategory: Schema.optionalKey(
          Schema.Struct({ key: Schema.String })
        ),
      })
    )
  ),
  subtasks: Schema.optionalKey(Schema.NullOr(Schema.Array(Keyed))),
  summary: Schema.optionalKey(Schema.NullOr(Schema.String)),
  updated: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

// The assignee as Jira takes it: an account, or null for nobody.
const assigneeOf = (id: string | null) =>
  id === null ? null : { accountId: id };

const RawIssue = Schema.Struct({
  fields: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  id: Schema.String,
  key: Schema.String,
});
type Raw = typeof RawIssue.Type;
const Extra = Schema.Record(Schema.String, Schema.Json);

// An issue's fields read once: the worker's own, and the extra ones the call asked for.
const readIssue = (raw: Raw, wanted: readonly string[] | undefined) => {
  const present = raw.fields ?? {};
  const extra = Object.fromEntries(
    (wanted ?? []).flatMap((name) =>
      present[name] === undefined ? [] : [[name, present[name]]]
    )
  );
  return Effect.all({
    extra: Effect.succeed(extra).pipe(service.as(Extra)),
    fields: Effect.succeed(present).pipe(service.as(Fields)),
  });
};

const summaryOf = (
  raw: Raw,
  { extra, fields }: Effect.Success<ReturnType<typeof readIssue>>,
  url: string
): IssueSummary => ({
  assignee: personOf(fields.assignee),
  created: fields.created ?? null,
  extra,
  id: raw.id,
  issue_type: fields.issuetype?.name ?? null,
  key: raw.key,
  priority: fields.priority?.name ?? null,
  project: fields.project ?? null,
  status: fields.status?.name ?? null,
  status_category: fields.status?.statusCategory?.key ?? null,
  summary: fields.summary ?? "",
  updated: fields.updated ?? null,
  url,
});

export const searchIssuesLive = implement(searchIssues, (input) =>
  Effect.gen(function* searchIssuesHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input);
    const found = yield* at
      .send({
        body: given({
          fields: [...LIST_FIELDS, ...(input.fields ?? [])],
          jql: input.jql,
          maxResults: yield* pageOf(input.limit),
          nextPageToken: input.page_token,
        }),
        method: "POST",
        path: `${API}/search/jql`,
        reads: true,
      })
      .pipe(
        service.as(
          Schema.Struct({
            isLast: Schema.optionalKey(Schema.Boolean),
            issues: Schema.Array(RawIssue),
            nextPageToken: Schema.optionalKey(Schema.NullOr(Schema.String)),
          })
        )
      );
    const issues = yield* Effect.all(
      found.issues.map((raw) =>
        readIssue(raw, input.fields).pipe(
          Effect.map((read) => summaryOf(raw, read, at.browse(raw.key)))
        )
      )
    );
    log.set({ jira: { issues: issues.length } });
    return {
      issues,
      next_page_token:
        found.isLast === true ? null : (found.nextPageToken ?? null),
    };
  })
);

export const getIssueLive = implement(getIssue, (input) =>
  Effect.gen(function* getIssueHandler() {
    const at = yield* siteOf(input, { issue: input.key });
    const raw = yield* at
      .send({
        method: "GET",
        ...at.issue(input.key),
        query: { fields: [...ISSUE_FIELDS, ...(input.fields ?? [])].join(",") },
      })
      .pipe(service.as(RawIssue));
    const read = yield* readIssue(raw, input.fields);
    const { fields } = read;
    const issue: Issue = {
      ...summaryOf(raw, read, at.browse(raw.key)),
      description: fromAdf(fields.description),
      due_date: fields.duedate ?? null,
      labels: fields.labels ?? [],
      parent: fields.parent?.key ?? null,
      reporter: personOf(fields.reporter),
      subtasks: (fields.subtasks ?? []).map((each) => each.key),
    };
    return issue;
  })
);

// The fields a create and an update both set, in Jira's shape; only those given are sent, and
// the call's own `fields` give way to the named ones.
const editable = (input: {
  readonly assignee_id?: string | null;
  readonly description?: string;
  readonly due_date?: string | null;
  readonly fields?: Readonly<Record<string, Schema.Json>>;
  readonly labels?: readonly string[];
  readonly priority?: string;
  readonly summary?: string;
}) => ({
  ...input.fields,
  ...given({
    assignee:
      input.assignee_id === undefined
        ? undefined
        : assigneeOf(input.assignee_id),
    description:
      input.description === undefined
        ? undefined
        : textToAdf(input.description),
    duedate: input.due_date,
    labels: input.labels,
    priority:
      input.priority === undefined ? undefined : { name: input.priority },
    summary: input.summary,
  }),
});

export const createIssueLive = implement(createIssue, (input) =>
  Effect.gen(function* createIssueHandler() {
    yield* requirePersonApproval(createIssue);
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { project: input.project });
    yield* createIssueAsked.heldTo(input, at);
    const fields = {
      ...editable(input),
      ...given({
        issuetype: { name: input.issue_type },
        parent: input.parent === undefined ? undefined : { key: input.parent },
        project: isId(input.project)
          ? { id: input.project }
          : { key: input.project },
      }),
    };
    const created = yield* at
      .send({ body: { fields }, method: "POST", path: `${API}/issue` })
      .pipe(
        service.as(Schema.Struct({ id: Schema.String, key: Schema.String }))
      );
    log.set({ jira: { issue: created.key } });
    return { id: created.id, key: created.key, url: at.browse(created.key) };
  })
);

/** The fields a change replaces as they are now, in Jira's own shape, to put back. */
const fieldsBefore = (
  at: Effect.Success<ReturnType<typeof siteOf>>,
  key: string,
  names: readonly string[]
) =>
  at
    .send({
      method: "GET",
      ...at.issue(key),
      query: { fields: names.join(",") },
    })
    .pipe(
      service.as(Schema.Struct({ fields: Extra })),
      Effect.map(({ fields }) => fields)
    );

const updating = (input: typeof updateIssue.input.Type) =>
  Effect.gen(function* updateIssueHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { issue: input.key });
    const {
      add_labels = [],
      description,
      description_adf,
      remove_labels = [],
      unchanged_since,
    } = input;
    const labels = [
      ...add_labels.map((label) => ({ add: label })),
      ...remove_labels.map((label) => ({ remove: label })),
    ];
    const fields = {
      ...editable(input),
      ...given({ description: description_adf }),
    };
    const changed = [
      ...Object.keys(fields),
      ...(labels.length > 0 ? ["labels"] : []),
    ];
    log.set({ jira: { changed } });
    const { updated = null, ...before } = yield* updateIssueAsked
      .heldTo(input, at)
      .pipe(
        Effect.andThen(
          fieldsBefore(
            at,
            input.key,
            unchanged_since === undefined ? changed : [...changed, "updated"]
          )
        ),
        Effect.mapError(
          unread("issue", (reason) => new IssueNotChanged({ reason }))
        )
      );
    if (unchanged_since !== undefined && updated !== unchanged_since) {
      return yield* new ChangedSince({
        updated: Predicate.isString(updated) ? updated : null,
      });
    }
    const next = description_adf ?? description;
    const gone =
      next === undefined
        ? {}
        : yield* keepsWhatIsThere(
            "description",
            before.description,
            next,
            textsAt(input.names, "dropped")
          );
    yield* at.send({
      body: { fields, ...(labels.length > 0 && { update: { labels } }) },
      method: "PUT",
      ...at.issue(input.key),
    });
    return { before, key: input.key, ...gone };
  });

export const updateIssueLive = implement(updateIssue, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(updateIssue);
    return yield* updating(input);
  })
);

export const deleteIssueLive = implement(deleteIssue, (input) =>
  Effect.gen(function* deleteIssueHandler() {
    yield* requirePersonApproval(deleteIssue);
    const at = yield* siteOf(input, { issue: input.key });
    yield* deleteIssueAsked.heldTo(input, at);
    yield* at.send({
      method: "DELETE",
      ...at.issue(input.key),
      query: { deleteSubtasks: input.delete_subtasks ?? false },
    });
    return { key: input.key };
  })
);

export const listTransitionsLive = implement(listTransitions, (input) =>
  Effect.gen(function* listTransitionsHandler() {
    const at = yield* siteOf(input, { issue: input.key });
    return { transitions: yield* transitionsOf(at, input.key) };
  })
);

const moving = (input: typeof transitionIssue.input.Type) =>
  Effect.gen(function* transitionIssueHandler() {
    const log = yield* EvlogLogger;
    const at = yield* siteOf(input, { issue: input.key });
    const offered = yield* readable(
      transitionsOf(at, input.key),
      "names.transition"
    );
    const [transition, ...more] = transitionsCalled(offered, input.to);
    if (transition === undefined || more.length > 0) {
      const available =
        transition === undefined ? offered : [transition, ...more];
      return yield* new ChoiceNotFound({
        available: available.map(
          (each) => `${each.name} (${each.id}, to ${each.to})`
        ),
        given: input.to,
        what: `${transition === undefined ? "" : "single "}transition of ${input.key} now`,
      });
    }
    yield* transitionIssueAsked.heldTo(input, at);
    log.set({ jira: { transition: transition.id } });
    const before = yield* readable(
      fieldsBefore(at, input.key, [
        "status",
        ...Object.keys(input.fields ?? {}),
      ])
    );
    yield* at.send({
      body: given({
        fields: input.fields,
        transition: { id: transition.id },
        update:
          input.comment === undefined
            ? undefined
            : { comment: [{ add: { body: textToAdf(input.comment) } }] },
      }),
      method: "POST",
      ...below(at.issue(input.key), "/transitions"),
    });
    return { before, key: input.key, transition };
  });

export const transitionIssueLive = implement(transitionIssue, (input) =>
  Effect.gen(function* asked() {
    yield* requirePersonApproval(transitionIssue);
    return yield* moving(input);
  })
);

/** What each does after its approval, for the person's own click on a page (items/change.ts). */
export const acts = { move: moving, update: updating };
