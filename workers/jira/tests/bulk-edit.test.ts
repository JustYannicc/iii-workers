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
        fields: ["customfield_10023: Colour"],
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
    task: Schema.Json,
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
    // It has a word for one of the two, and none for the other.
    queued({
      processedAccessibleIssues: [20_000],
      status: "COMPLETE",
      totalIssueCount: 1,
    }),
    // Counts one that the person cannot see, changed or not.
    queued({
      invalidOrInaccessibleIssueCount: 1,
      processedAccessibleIssues: [20_000, 20_001],
      status: "COMPLETE",
      totalIssueCount: 3,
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
        "It is complete, and says of 0 of 2 issues that they were changed. 1 failed: task.failedAccessibleIssues has their ids and why. It does not say what became of 1: read the issues again.",
      ],
      [
        true,
        true,
        "10779",
        "It is complete, and says of 1 of 2 issues that they were changed. It does not say what became of 1: read the issues again.",
      ],
      [
        true,
        true,
        "10779",
        "It is complete, and says of 2 of 3 issues that they were changed. It does not say what became of 1: read the issues again.",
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

const SUBMITTED = { accountId: "5b10a2844c20165700ede21g" };
/** The two answers in the description of Atlassian's read of the task, which has its times as numbers. */
const RUNNING = {
  created: 1_690_180_055_963,
  progressPercent: 65,
  started: 1_690_180_056_206,
  status: "RUNNING",
  submittedBy: SUBMITTED,
  taskId: "10779",
  updated: 169_018_005_829,
};
const COMPLETED = {
  created: 1_709_189_449_954,
  invalidOrInaccessibleIssueCount: 0,
  processedAccessibleIssues: [10_001, 10_002],
  progressPercent: 100,
  started: 1_709_189_450_154,
  status: "COMPLETE",
  submittedBy: SUBMITTED,
  taskId: "10000",
  totalIssueCount: 2,
  updated: 1_709_189_450_354,
};
const READS = taking(jira.apiGetBulkOperationProgress);
test("Atlassian's own examples of the task are read, by the edit and by the read of the task", async () => {
  const written = {
    ...RUNNING,
    created: "2023-07-24T06:27:35.963Z",
    started: "2023-07-24T06:27:36.206Z",
    updated: "2023-07-24T06:27:38.029Z",
  };
  const tasks = [RUNNING, COMPLETED, written];
  const edits = await made(tasks.map((task) => queued(task)));
  assert.deepEqual(
    edits.map(({ result }) => {
      assert.ok(result._tag === "Success", JSON.stringify(result));
      const { answer, before } = readAnswer(result.success);
      return [answer.finished, answer.task_id, before !== null, answer.task];
    }),
    tasks.map((task) => [task.status === "COMPLETE", "10779", true, task])
  );
  const reads = await made(
    tasks.map((task) => ({
      contract: READS,
      input: { taskId: "10779" },
      there: { ...THERE, [QUEUE]: task },
    }))
  );
  assert.deepEqual(
    reads.map(({ result }) =>
      result._tag === "Success" ? result.success : result.failure
    ),
    tasks
  );
});

test("a task in no form Atlassian documents never fails an edit that went out", async () => {
  const tasks: readonly Schema.Json[] = [
    { status: { name: "RUNNING" }, taskId: 10_779 },
    {
      created: { at: 1 },
      failedAccessibleIssues: ["20001"],
      status: "COMPLETE",
    },
    {
      processedAccessibleIssues: "all",
      status: "COMPLETE",
      totalIssueCount: "2",
    },
    ["RUNNING"],
    "RUNNING",
    null,
  ];
  const all = await made(
    tasks.map((task) => ({
      answers: { body: { taskId: "10779" }, status: 201 },
      there: { ...issuesThere(["WEB-1", "OPS-2"]), [QUEUE]: task },
    }))
  );
  const UNTOLD =
    "It is complete, and says of 0 of 2 issues that they were changed. It does not say what became of 2: read the issues again.";
  assert.deepEqual(
    all.map(({ result, sent }) => {
      assert.ok(result._tag === "Success", JSON.stringify(result));
      assert.equal(changes(sent).length, 1);
      const { answer, before } = readAnswer(result.success);
      assert.notEqual(before, null);
      assert.equal(answer.task_id, "10779");
      return answer.finished
        ? answer.look
        : /Do not send it again/u.test(answer.look);
    }),
    [true, UNTOLD, UNTOLD, true, true, true]
  );
});

/** A call that sets a custom field to a choice and another to a date, with these names for them. */
const both = (names: readonly string[]) =>
  changing(
    {
      datePickerFields: [
        {
          date: { formattedDate: "05-01-2027" },
          fieldId: "customfield_10024",
        },
      ],
      singleSelectFields: [
        { fieldId: "customfield_10023", option: { optionId: 501 } },
      ],
    },
    ["customfield_10024", "customfield_10023"],
    {
      choices: ["Red"],
      fields: names,
      had: ["WEB-1 customfield_10023: Green", "WEB-1 customfield_10024: none"],
    }
  );
test("each custom field is named behind its id, so none has another's value in the line", () => {
  const fields = ["customfield_10023: Colour", "customfield_10024: Start"];
  assert.match(
    lineOf(both(fields)),
    /^Set "Colour" \(id 10023\) to "Red", set "Start" \(id 10024\) to 5 January 2027, on /u
  );
  assert.match(
    lineOf(both(fields.toReversed())),
    /^This will be refused: names\.fields\[0\] has to begin with "customfield_10023: "/u
  );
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
    const { instead, reason, what, which } = failure;
    assert.equal(
      instead?.includes("jira::api::bulk-fetch-issues") ?? false,
      reason === "unreadable"
    );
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
      fields: ["customfield_10023: Colour"],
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
  const KINDS =
    /takes only labels without spaces to ADD or REMOVE.*jira::api::edit-issue/u;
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
    ...["two words", " ", ""].map(
      (name) =>
        [
          of({ labelsFields: [{ ...ADDS, labels: [{ name }] }] }, "labels"),
          KINDS,
        ] as const
    ),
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
    [of({ labelsFields: [ADDS, ADDS] }, "labels", "labels"), /two calls/u],
    [of({ priority: HIGH }, "priority", "priority"), FIELDS],
    [
      of({ richTextFields: [{ fieldId: "description" }] }, "description"),
      /richTextFields.* is not taken here: jira::api::edit-issue/u,
    ],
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
