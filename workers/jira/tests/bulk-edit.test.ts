// One change on many issues at once: what the person reads, that each issue is as they read it right
// before, and what the answer says of each of them afterwards.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved, TaskFailed, valueAt } from "atlassian";
import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import * as jira from "../src/contracts.ts";
import { joined } from "./examples.ts";
import { make, THERE } from "./jira-answers.ts";
import type { Asked } from "./jira-answers.ts";
import { taking } from "./taking.ts";

const API = "/rest/api/3";
const EDITS = taking(jira.apiSubmitBulkEdit);
const SENT = `POST ${API}/bulk/issues/fields`;
const lineOf = (given: Given) =>
  functions.lineOf(jira.apiSubmitBulkEdit.id, given) ?? assert.fail();

const ADDS = {
  bulkEditMultiSelectFieldOption: "ADD",
  fieldId: "labels",
  labels: [{ name: "urgent" }],
};
const HIGH = { priorityId: "2" };
const keysOf = (many: number) =>
  Array.from(
    { length: many },
    (_, at) => `${at % 2 === 0 ? "WEB" : "OPS"}-${at + 1}`
  );
/** A call that adds a label to these issues and gives them a priority, with other parts of its body. */
const editing = (
  keys: readonly string[],
  body: Given = {},
  names: Given = {}
): Given => ({
  body: joined(
    {
      editedFieldsInput: { labelsFields: [ADDS], priority: HIGH },
      selectedActions: ["labels", "priority"],
      selectedIssueIdsOrKeys: keys,
    },
    body
  ),
  names: joined(
    {
      had: keys.map((key) => `${key} priority: Medium`),
      issues: keys.map((key) => `About ${key}`),
      priority: "High",
    },
    names
  ),
});
/** The same with other fields, which the call names as it should. */
const changing = (
  editedFieldsInput: Given,
  selectedActions: readonly string[],
  names: Given
): Given => ({
  body: {
    editedFieldsInput,
    selectedActions,
    selectedIssueIdsOrKeys: ["WEB-1"],
  },
  names: joined({ issues: ["About WEB-1"] }, names),
});

type There = Asked["there"];
/** Issues as Jira has them: each with a label, a priority and nobody. */
const issuesThere = (
  keys: readonly string[],
  more: Readonly<Record<string, Given>> = {}
) => {
  const there: There = {
    ...THERE,
    ...Object.fromEntries(
      keys.map((key, at) => [
        `${API}/issue/${key}`,
        {
          fields: joined(
            {
              assignee: null,
              customfield_10023: null,
              duedate: null,
              labels: at === 0 ? ["urgent"] : [],
              priority: { id: "3", name: "Medium" },
              summary: `About ${key}`,
            },
            more[key] ?? {}
          ),
          id: String(20_000 + at),
          key,
        },
      ])
    ),
  };
  return there;
};
const made = async (cases: readonly Partial<Asked>[]) =>
  await make(
    cases.map((each) => ({
      allowed: true,
      contract: EDITS,
      input: editing(["WEB-1", "OPS-2"]),
      there: issuesThere(["WEB-1", "OPS-2"]),
      ...each,
    }))
  );
const changes = (sent: readonly string[]) =>
  sent.filter((one) => !one.startsWith("GET "));

test("it says what is set, on which issues, what they have now, and whether they are mailed", () => {
  const lines = [
    editing(["WEB-1", "OPS-2"]),
    editing(["WEB-1"], { sendBulkNotification: false }),
    changing(
      {
        labelsFields: [
          {
            ...ADDS,
            bulkEditMultiSelectFieldOption: "REMOVE",
            labels: [{ name: "a" }, { name: "b" }],
          },
        ],
        singleSelectClearableUserPickerFields: [
          {
            fieldId: "assignee",
            user: { accountId: "5b10ac8d82e05b22cc7d4ef5" },
          },
        ],
      },
      ["assignee", "labels"],
      {
        had: ["WEB-1 assignee: none"],
        people: ["Ada Lovelace"],
      }
    ),
    changing(
      {
        datePickerFields: [
          { date: { formattedDate: "05-01-2027" }, fieldId: "duedate" },
        ],
        singleSelectFields: [
          { fieldId: "customfield_10023", option: { optionId: -1 } },
        ],
      },
      ["customfield_10023", "duedate"],
      {
        fields: ["Colour"],
        had: ["WEB-1 customfield_10023: Red: dark", "WEB-1 duedate: none"],
      }
    ),
  ].map(lineOf);
  assert.deepEqual(lines, [
    'Add the label "urgent", set the priority to "High", on WEB-1 "About WEB-1" (now "Medium"), OPS-2 "About OPS-2" (now "Medium"), mailing those who follow them. As default account',
    'Add the label "urgent", set the priority to "High", on WEB-1 "About WEB-1" (now "Medium"), without the mail about many changes. As default account',
    'Take off the labels "a", "b", assign to "Ada Lovelace" (id …7d4ef5), who may be told, on WEB-1 "About WEB-1" (now "none"), mailing those who follow them. As default account',
    'Empty "Colour" (id 10023), set the due date to 5 January 2027, on WEB-1 "About WEB-1" (now "Red: dark", "none"), mailing those who follow them. As default account',
  ]);
});

test("where the issues have no room it says how many and in which projects, and wants the whole call shown", async () => {
  const keys = keysOf(100);
  const input = editing(keys);
  assert.deepEqual(
    [input, editing(["A-1", "B-1", "C-1", "D-1", ...keysOf(40)])].map(lineOf),
    [
      'Add the label "urgent", set the priority to "High", on 100 issues of WEB, OPS, mailing those who follow them. More: open the whole call. As default account',
      'Add the label "urgent", set the priority to "High", on 44 issues of 6 projects, mailing those who follow them. More: open the whole call. As default account',
    ]
  );
  const there = issuesThere(keys);
  const [glanced, shown] = await made([
    { input, isGlanced: true, there },
    { input, there },
  ]);
  assert.ok(glanced?.result._tag === "Failure");
  assert.ok(glanced.result.failure instanceof NeedsPersonApproval);
  assert.deepEqual(glanced.sent, []);
  assert.equal(shown?.result._tag, "Success", JSON.stringify(shown?.result));
  // A hundred issues are read together: the titles, what they have, and what is handed back.
  assert.deepEqual(shown.sent, [
    `GET ${API}/issue/bulkfetch`,
    `GET ${API}/issue/bulkfetch`,
    `GET ${API}/issue/bulkfetch`,
    `GET ${API}/priority/2`,
    SENT,
  ]);
});

const Answered = Schema.Struct({
  answer: Schema.Struct({
    finished: Schema.Boolean,
    look: Schema.String,
    started: Schema.Json,
    task_id: Schema.NullOr(Schema.String),
  }),
  before: Schema.Json,
});
const readAnswer = Schema.decodeUnknownSync(Answered);
const QUEUE = `${API}/bulk/queue/10779`;
const queued = (task: Given) => ({
  answers: { body: { taskId: "10779" }, status: 201 },
  there: {
    ...issuesThere(["WEB-1", "OPS-2"]),
    [QUEUE]: joined({ taskId: "10779" }, task),
  },
});
test("it answers that it was started, what each issue had, and which of them Jira left as they were", async () => {
  const cases = [
    queued({ progressPercent: 10, status: "RUNNING" }),
    queued({
      failedAccessibleIssues: {},
      invalidOrInaccessibleIssueCount: 0,
      processedAccessibleIssues: [20_000, 20_001],
      status: "COMPLETE",
    }),
    queued({
      failedAccessibleIssues: { 20_001: ["No permission"] },
      invalidOrInaccessibleIssueCount: 1,
      status: "COMPLETE",
    }),
  ];
  const all = await made(cases);
  const answers = all.map(({ result, sent }) => {
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(sent.slice(-2), [SENT, `GET ${QUEUE}`]);
    return readAnswer(result.success);
  });
  assert.deepEqual(
    answers.map(({ answer: { finished, look, started, task_id } }) => [
      finished,
      started,
      task_id,
      look,
    ]),
    [
      [
        false,
        true,
        "10779",
        "jira::api::get-bulk-operation-progress with the taskId 10779 says how it ends. It can take minutes. Do not send it again meanwhile.",
      ],
      [true, true, "10779", "It is complete."],
      [
        true,
        true,
        "10779",
        "It is complete, but not for every issue: 1 failed, by their ids in task.failedAccessibleIssues with why, and 1 it could not find or does not let the person see.",
      ],
    ]
  );
  const priority = { id: "3", name: "Medium" };
  // The label was on the first issue already.
  assert.deepEqual(answers[0]?.before, {
    "OPS-2": { already: [], fields: { labels: [], priority }, id: "20001" },
    "WEB-1": {
      already: ["urgent"],
      fields: { labels: ["urgent"], priority },
      id: "20000",
    },
  });
  assert.deepEqual(all[0]?.bodies, [editing(["WEB-1", "OPS-2"]).body]);
  const [gaveUp] = await made([queued({ status: "FAILED" })]);
  assert.ok(gaveUp?.result._tag === "Failure");
  assert.ok(gaveUp.result.failure instanceof TaskFailed);
});

test("a label that is taken off says on which issues it was not", async () => {
  const input = editing(["WEB-1", "OPS-2"], {
    editedFieldsInput: {
      labelsFields: [{ ...ADDS, bulkEditMultiSelectFieldOption: "REMOVE" }],
      priority: HIGH,
    },
  });
  const [one] = await made([{ input }]);
  assert.ok(one?.result._tag === "Success", JSON.stringify(one?.result));
  const { before } = readAnswer(one.result.success);
  assert.deepEqual(
    ["WEB-1", "OPS-2"].map((key) =>
      valueAt({ before }, "before", key, "already")
    ),
    [[], ["urgent"]]
  );
});

test("an issue that is otherwise by then, or cannot be read, stops all of it, and the failure says which", async () => {
  const keys = ["WEB-1", "OPS-2"];
  const { [`${API}/issue/OPS-2`]: _gone, ...without } = issuesThere(keys);
  const cases = [
    [
      issuesThere(keys, {
        "OPS-2": { priority: { id: "1", name: "Highest" } },
      }),
      { reason: "reads_otherwise", what: "names.had", which: "OPS-2 priority" },
    ],
    [
      issuesThere(keys, { "OPS-2": { priority: "Medium" } }),
      { reason: "unreadable", what: "names.had", which: "OPS-2 priority" },
    ],
    [
      issuesThere(keys, { "OPS-2": { summary: "Another" } }),
      { reason: "reads_otherwise", what: "names.issues", which: "OPS-2" },
    ],
    [
      without,
      { reason: "unreadable", what: "names.had", which: "OPS-2 priority" },
    ],
  ] as const;
  const all = await made(cases.map(([there]) => ({ there })));
  for (const [at, [, says]] of cases.entries()) {
    const { result, sent } = all[at] ?? assert.fail();
    assert.ok(result._tag === "Failure", JSON.stringify(result));
    const { failure } = result;
    assert.ok(failure instanceof NotWhatWasApproved, String(failure));
    const { reason, what, which } = failure;
    assert.deepEqual({ reason, what, which }, says);
    assert.match(failure.message, /for OPS-2/u);
    // Nothing of what stands there: failures end up in traces.
    assert.doesNotMatch(JSON.stringify(failure), /Highest|Another|Medium/u);
    assert.deepEqual(changes(sent), []);
  }
  // A choice of two steps, of which the call would only say the first.
  const chosen = changing(
    {
      singleSelectFields: [
        { fieldId: "customfield_10023", option: { optionId: 501 } },
      ],
    },
    ["customfield_10023"],
    {
      choices: ["Red"],
      fields: ["Colour"],
      had: ["WEB-1 customfield_10023: Green"],
    }
  );
  const [whole, halfSaid] = await made(
    [{ value: "Green" }, { child: { value: "Dark" }, value: "Green" }].map(
      (value) => ({
        input: chosen,
        there: issuesThere(["WEB-1"], {
          "WEB-1": { customfield_10023: value },
        }),
      })
    )
  );
  assert.equal(whole?.result._tag, "Success", JSON.stringify(whole?.result));
  assert.ok(halfSaid?.result._tag === "Failure");
  assert.deepEqual(changes(halfSaid.sent), []);
  // Labels alone replace nothing, and still have to be read.
  const labels = changing({ labelsFields: [ADDS] }, ["labels"], {
    had: [],
  });
  const [unread] = await made([
    {
      input: labels,
      there: issuesThere(["WEB-1"], { "WEB-1": { labels: null } }),
    },
  ]);
  assert.ok(unread?.result._tag === "Failure", JSON.stringify(unread?.result));
  assert.ok(unread.result.failure instanceof NotWhatWasApproved);
  assert.equal(unread.result.failure.what, "before");
  assert.deepEqual(changes(unread.sent), []);
});

const person = (accountId: string) => ({
  singleSelectClearableUserPickerFields: [
    { fieldId: "assignee", user: { accountId } },
  ],
});
const date = (formattedDate: string) => ({
  datePickerFields: [{ date: { formattedDate }, fieldId: "duedate" }],
});
test("what no line could say truly is refused, with what does it instead", () => {
  const of = (edited: Given, ...fields: readonly string[]) =>
    editing(["WEB-1"], { editedFieldsInput: edited, selectedActions: fields });
  const KINDS = /takes only labels to ADD or REMOVE.*jira::api::edit-issue/u;
  const ONES = /1 to 100 issues by their keys/u;
  const FIELDS = /selectedActions has to name the fields/u;
  const cases: readonly (readonly [Given, RegExp])[] = [
    [editing([]), ONES],
    [editing(keysOf(101)), ONES],
    [editing(["WEB-1", "WEB-1"]), ONES],
    [editing(["10001"]), ONES],
    ...["REPLACE", "REMOVE_ALL"].map(
      (how) =>
        [
          of(
            {
              labelsFields: [{ ...ADDS, bulkEditMultiSelectFieldOption: how }],
            },
            "labels"
          ),
          KINDS,
        ] as const
    ),
    [of({ labelsFields: [{ ...ADDS, labels: [] }] }, "labels"), KINDS],
    [of({}, "labels"), KINDS],
    [of(person("-1"), "assignee"), KINDS],
    // The month first, no day there is, and Atlassian's other way to write one.
    ...["01-31-2027", "31-02-2027", "5/Jan/27", "2027-01-05"].map(
      (each) => [of(date(each), "duedate"), KINDS] as const
    ),
    [
      of(
        {
          labelsFields: [
            { ...ADDS, labelProperties: [{ color: "RED", name: "urgent" }] },
          ],
        },
        "labels"
      ),
      KINDS,
    ],
    [of({ priority: HIGH }, "priority", "labels"), FIELDS],
    [of({ labelsFields: [ADDS], priority: HIGH }, "labels"), FIELDS],
    [of({ labelsFields: [ADDS, ADDS] }, "labels", "labels"), FIELDS],
    [of({ issueType: { issueTypeId: "1" } }, "issuetype"), /submit-bulk-move/u],
    [of({ status: { statusId: "1" } }, "status"), /submit-bulk-transition/u],
    [
      editing(
        ["WEB-1", "OPS-2"],
        {},
        {
          had: ["OPS-2 priority: Medium", "WEB-1 priority: Medium"],
        }
      ),
      /names\.had\[0\] has to begin with \\?"WEB-1 priority: /u,
    ],
  ];
  for (const [given, why] of cases) {
    const line = lineOf(given);
    assert.match(line, /^This will be refused: /u, JSON.stringify(given));
    assert.match(line, why);
    assert.ok(line.length <= 256, line);
  }
});
