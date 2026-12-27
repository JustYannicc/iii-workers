// One full call of every function that asks: each field it takes has a value, and each thing it
// names by id has its name. tests/lines.test.ts changes them field by field.
import type { Given } from "atlassian";
import type { Example } from "atlassian/testing";
import type { Schema } from "effect";

const TITLE = "Fix the roof";
const ISSUE = "PROJ-1";
const issue = { issue: TITLE };
const issues = { issues: [TITLE, "Paint the door"] };
const TWO = ["PROJ-1", "PROJ-2"];
const ADA = ["Ada Lovelace"];
const say = (text: string) => ({
  content: [{ content: [{ text, type: "text" }], type: "paragraph" }],
  type: "doc",
  version: 1,
});
const FIELDS = {
  assignee: { accountId: "5b10ac8d82e05b22cc7d4ef5" },
  customfield_10023: { value: "Red" },
  description: say("It drips"),
  labels: ["roof"],
  priority: { name: "High" },
  summary: "Tiles",
};
const UPDATE = {
  customfield_10024: [{ set: 5 }],
  versions: [{ add: { name: "1.0" } }],
};
const edited = {
  call: {
    body: { fields: FIELDS, update: UPDATE },
    issueIdOrKey: ISSUE,
    names: {
      ...issue,
      dropped: [],
      fields: ["Colour", "Points"],
      people: ADA,
    },
  },
};
const visibility = { type: "role", value: "Developers" };
const kinds = { "body.visibility.type": "group" };
const project = { project: "Website" };
const version = { ...project, version: "2.0" };
const component = { ...project, component: "Tiles" };
const EVERYONE = { sharePermissions: [{ type: "loggedin" }] };
const NOBODY = { editPermissions: [], sharePermissions: [] };
const SHARES = {
  editPermissions: [{ group: { name: "editors" }, type: "group" }],
  sharePermissions: [
    { project: { id: "10000" }, type: "project" },
    { type: "user", user: { accountId: "5b10ac8d82e05b22cc7d4ef5" } },
  ],
};
const sharedNames = { people: ADA, projects: ["Website"] };

const theDashboard = {
  dashboard: "Roof",
  editedBy: ["the group editors"],
  seenBy: ["the project Website"],
};
const restricted = { seenBy: "the role Developers" };
const readBy = { seenBy: "everyone who sees the issue" };

/** Several objects as one, a later one's fields over an earlier one's. */
export const joined = (...parts: readonly Schema.JsonObject[]): Given =>
  Object.fromEntries(parts.flatMap((part) => Object.entries(part)));

/** One issue, edited by a body for that: `instead` is a whole other call for what cannot change alone. */
const bulkEdited = (
  editedFieldsInput: Schema.JsonObject,
  selectedActions: readonly string[],
  names: Schema.JsonObject
): Given => ({
  body: {
    editedFieldsInput,
    selectedActions,
    selectedIssueIdsOrKeys: [ISSUE],
    sendBulkNotification: true,
  },
  names: joined({ issues: [TITLE] }, names),
});
const labelled = bulkEdited(
  {
    labelsFields: [
      {
        bulkEditMultiSelectFieldOption: "ADD",
        fieldId: "labels",
        labels: [{ name: "urgent" }],
      },
    ],
    priority: { priorityId: "2" },
  },
  ["labels", "priority"],
  { had: ["PROJ-1 priority: Medium"], priority: "High" }
);
const assigned = bulkEdited(
  {
    singleSelectClearableUserPickerFields: [
      {
        fieldId: "assignee",
        user: { accountId: "5b10ac8d82e05b22cc7d4ef5" },
      },
    ],
  },
  ["assignee"],
  { had: ["PROJ-1 assignee: Bentley Cook (id u-2)"], people: ADA }
);
const chosen = bulkEdited(
  {
    datePickerFields: [
      { date: { formattedDate: "05-01-2027" }, fieldId: "duedate" },
    ],
    singleSelectFields: [
      { fieldId: "customfield_10023", option: { optionId: 501 } },
    ],
  },
  ["customfield_10023", "duedate"],
  {
    choices: ["Red"],
    fields: ["customfield_10023: Colour"],
    had: ["PROJ-1 customfield_10023: Green", "PROJ-1 duedate: none"],
  }
);
const bulkEdits: readonly Example[] = [
  {
    call: labelled,
    instead: {
      "body.editedFieldsInput.labelsFields.0.fieldId": assigned,
      "body.selectedActions.0": assigned,
      "body.selectedActions.1": assigned,
      "body.selectedIssueIdsOrKeys.0": assigned,
      "names.had.0": assigned,
    },
    others: {
      "body.editedFieldsInput.labelsFields.0.bulkEditMultiSelectFieldOption":
        "REMOVE",
    },
  },
  {
    call: assigned,
    instead: {
      "body.editedFieldsInput.singleSelectClearableUserPickerFields.0.fieldId":
        labelled,
      "body.selectedActions.0": labelled,
      "body.selectedIssueIdsOrKeys.0": labelled,
    },
  },
  {
    call: chosen,
    instead: {
      "body.editedFieldsInput.datePickerFields.0.fieldId": labelled,
      "body.editedFieldsInput.singleSelectFields.0.fieldId": labelled,
      // An option's name stands for its id, and more than one can have the name.
      "body.editedFieldsInput.singleSelectFields.0.option.optionId": labelled,
      "body.selectedActions.0": labelled,
      "body.selectedActions.1": labelled,
      "body.selectedIssueIdsOrKeys.0": labelled,
    },
    others: {
      "body.editedFieldsInput.datePickerFields.0.date.formattedDate":
        "06-01-2027",
    },
  },
];

/** Whom a share is for cannot change alone: tried by a whole other call, whose names fit it. */
const sharing = (
  body: Schema.JsonObject,
  names: Schema.JsonObject,
  rest: Schema.JsonObject = {}
): readonly Example[] => {
  const other = joined(rest, { body: joined(body, NOBODY), names });
  return [
    {
      call: joined(rest, {
        body: joined(body, SHARES),
        names: joined(names, sharedNames),
      }),
      instead: {
        "body.editPermissions.0.type": other,
        "body.sharePermissions.0.type": other,
        "body.sharePermissions.1.type": other,
      },
    },
    {
      call: joined(rest, { body: joined(body, NOBODY, EVERYONE), names }),
      others: {
        "body.editPermissions": [{ type: "global" }],
        "body.sharePermissions.0.type": "global",
      },
    },
  ];
};
const SPRINT = {
  endDate: "2027-01-15",
  goal: "Dry by spring",
  name: "Sprint 8",
  startDate: "2027-01-01",
};
const VERSION = {
  archived: false,
  description: "The big one",
  driver: "5b10ac8d82e05b22cc7d4ef5",
  name: "2.0",
  releaseDate: "2027-02-01",
  released: true,
  startDate: "2027-01-01",
};
const LINK = {
  globalId: "wiki-1",
  object: {
    summary: "How it was done",
    title: "Roof",
    url: "https://example.com/roof",
  },
  relationship: "explained by",
};
const inRole = { ...project, role: "Developers" };

export const examples = {
  "agile::create-board": {
    call: {
      body: {
        filterId: 10_001,
        location: { projectKeyOrId: "WEB", type: "project" },
        name: "Roof",
        type: "scrum",
      },
      names: { ...project, filter: "All of it" },
    },
    others: { "body.location.type": "user", "body.type": "kanban" },
  },
  "agile::create-sprint": {
    call: {
      body: { ...SPRINT, originBoardId: 7 },
      names: { board: "Roof" },
    },
  },
  "agile::delete-board": { call: { boardId: 7, names: { board: "Roof" } } },
  "agile::delete-sprint": {
    call: { names: { sprint: "Sprint 8" }, sprintId: 8 },
  },
  "agile::estimate-issue-for-board": {
    call: {
      boardId: 7,
      body: { value: "3" },
      issueIdOrKey: ISSUE,
      names: { ...issue, board: "Roof" },
    },
  },
  "agile::move-issues-to-backlog": {
    call: { body: { issues: TWO }, names: issues },
  },
  "agile::move-issues-to-backlog-for-board": {
    call: {
      boardId: 7,
      body: {
        issues: TWO,
        rankAfterIssue: "PROJ-8",
        rankBeforeIssue: "PROJ-9",
      },
      names: { ...issues, board: "Roof" },
    },
  },
  "agile::move-issues-to-board": {
    call: {
      boardId: 7,
      body: {
        issues: TWO,
        rankAfterIssue: "PROJ-8",
        rankBeforeIssue: "PROJ-9",
      },
      names: { ...issues, board: "Roof" },
    },
  },
  "agile::move-issues-to-epic": {
    call: {
      body: { issues: TWO },
      epicIdOrKey: "PROJ-5",
      names: { ...issues, epic: "The roof" },
    },
  },
  "agile::move-issues-to-sprint-and-rank": {
    call: {
      body: {
        issues: TWO,
        rankAfterIssue: "PROJ-8",
        rankBeforeIssue: "PROJ-9",
      },
      names: { ...issues, sprint: "Sprint 8" },
      sprintId: 8,
    },
  },
  "agile::partially-update-epic": {
    call: {
      body: {
        color: { key: "color_1" },
        done: true,
        name: "Roof",
        summary: "The new roof",
      },
      epicIdOrKey: "PROJ-5",
      names: { epic: "The roof" },
    },
  },
  "agile::partially-update-sprint": {
    call: {
      body: { ...SPRINT, state: "active" },
      names: { sprint: "Sprint 8" },
      sprintId: 8,
    },
    others: { "body.state": "closed" },
  },
  "agile::rank-epics": {
    call: {
      body: { rankAfterEpic: "PROJ-8", rankBeforeEpic: "PROJ-9" },
      epicIdOrKey: "PROJ-5",
      names: { epic: "The roof" },
    },
  },
  "agile::rank-issues": {
    call: {
      body: {
        issues: TWO,
        rankAfterIssue: "PROJ-8",
        rankBeforeIssue: "PROJ-9",
      },
      names: issues,
    },
  },
  "agile::remove-issues-from-epic": {
    call: { body: { issues: TWO }, names: issues },
  },
  "agile::swap-sprint": {
    call: {
      body: { sprintToSwapWith: 9 },
      names: { other: "Sprint 9", sprint: "Sprint 8" },
      sprintId: 8,
    },
  },
  "agile::toggle-features": {
    call: {
      boardId: 7,
      body: { enabling: true, feature: "jsw.agility.backlog" },
      names: { board: "Roof" },
    },
  },
  "agile::update-sprint": {
    call: {
      body: { ...SPRINT, state: "active" },
      names: { sprint: "Sprint 8" },
      sprintId: 8,
    },
    others: { "body.state": "closed" },
  },
  "api::add-actor-users": {
    call: {
      body: { group: ["roofers"], user: ["5b10ac8d82e05b22cc7d4ef5"] },
      id: 10_002,
      names: { ...inRole, people: ADA },
      projectIdOrKey: "WEB",
    },
  },
  "api::add-attachment": {
    call: {
      files: [
        { base64: "aGVsbG8=", content_type: "text/plain", name: "a.txt" },
      ],
      issueIdOrKey: ISSUE,
      names: issue,
    },
    others: { "files.0.base64": "aGVsbG9v" },
  },
  "api::add-comment": {
    call: {
      body: { body: say("Done"), visibility },
      issueIdOrKey: ISSUE,
      names: { ...issue, ...readBy },
    },
    others: kinds,
  },
  "api::add-gadget": [
    { moduleKey: "com.atlassian.jira.gadgets:filter-results-gadget" },
    { uri: "rest/gadgets/1.0/g/filter.xml" },
  ].map((kind) => ({
    call: {
      body: { ...kind, color: "blue", title: "Open ones" },
      dashboardId: 10_000,
      names: { dashboard: "Roof" },
    },
  })),
  "api::add-share-permission": [
    [
      "user",
      { accountId: "5b10ac8d82e05b22cc7d4ef5" },
      { people: ADA },
    ] as const,
    ["group", { groupname: "roofers" }, {}] as const,
    ["project", { projectId: "10000" }, project] as const,
    [
      "projectRole",
      { projectId: "10000", projectRoleId: "10002" },
      inRole,
    ] as const,
    ["global", {}, { seenBy: ["the project Website"] }] as const,
  ].map(([type, who, names]) => ({
    call: {
      body: { ...who, type },
      id: 10_001,
      names: { filter: "All of it", ...names },
    },
    instead: {
      "body.type": {
        body: { type: type === "global" ? "authenticated" : "global" },
        id: 10_001,
        names: { filter: "All of it", seenBy: [] },
      },
    },
  })),
  "api::add-vote": { call: { issueIdOrKey: ISSUE, names: issue } },
  "api::add-watcher": {
    call: {
      body: "5b10ac8d82e05b22cc7d4ef5",
      issueIdOrKey: ISSUE,
      names: { ...issue, people: ADA },
    },
  },
  "api::add-worklog": {
    call: {
      adjustEstimate: "new",
      body: {
        comment: say("Tiles"),
        started: "2027-01-01T09:00:00.000+0000",
        timeSpent: "1h",
        timeSpentSeconds: 3600,
        visibility,
      },
      issueIdOrKey: ISSUE,
      names: issue,
      newEstimate: "2d",
      notifyUsers: true,
      reduceBy: "1h",
    },
    others: { ...kinds, adjustEstimate: "leave" },
  },
  "api::archive-issues": {
    call: { body: { issueIdsOrKeys: TWO }, names: issues },
  },
  "api::archive-plan": { call: { names: { plan: "2027" }, planId: 3 } },
  "api::archive-project": {
    call: { names: project, projectIdOrKey: "WEB" },
  },
  "api::assign-issue": {
    call: {
      body: { accountId: "5b10ac8d82e05b22cc7d4ef5" },
      issueIdOrKey: ISSUE,
      names: { ...issue, people: ADA },
    },
  },
  "api::bulk-delete-worklogs": {
    call: {
      adjustEstimate: "auto",
      body: { ids: [1, 2] },
      issueIdOrKey: ISSUE,
      names: {
        ...issue,
        works: ["1h by Ada Lovelace", "2h by Bentley Cook"],
      },
    },
    // Not the other one's id: the list takes each once.
    others: { adjustEstimate: "leave", "body.ids.0": 3 },
  },
  "api::bulk-edit-dashboards": [
    {
      call: {
        body: {
          action: "changePermission",
          entityIds: [10_000],
          permissionDetails: SHARES,
        },
        names: { ...sharedNames, ...theDashboard },
      },
      instead: Object.fromEntries(
        [
          "editPermissions.0.type",
          "sharePermissions.0.type",
          "sharePermissions.1.type",
        ].map((share) => [
          `body.permissionDetails.${share}`,
          {
            body: {
              action: "changePermission",
              entityIds: [10_000],
              permissionDetails: NOBODY,
            },
            names: theDashboard,
          },
        ])
      ),
      others: { "body.action": "removePermission" },
    },
    {
      call: {
        body: {
          action: "changeOwner",
          changeOwnerDetails: {
            autofixName: true,
            newOwner: "5b10ac8d82e05b22cc7d4ef5",
          },
          entityIds: [10_000],
        },
        names: { ...theDashboard, owner: "Bentley Cook", people: ADA },
      },
      instead: {
        "body.action": {
          body: {
            action: "changePermission",
            entityIds: [10_000],
            permissionDetails: NOBODY,
          },
          names: theDashboard,
        },
      },
    },
  ],
  "api::bulk-move-worklogs": {
    call: {
      adjustEstimate: "auto",
      body: { ids: [1], issueIdOrKey: "PROJ-2" },
      issueIdOrKey: ISSUE,
      names: {
        ...issue,
        target: "Paint the door",
        works: ["1h by Ada Lovelace"],
      },
    },
    others: { adjustEstimate: "leave" },
  },
  "api::cancel-task": {
    call: { names: { task: "Bulk edit" }, taskId: "10641" },
  },
  "api::change-filter-owner": {
    call: {
      body: { accountId: "5b10ac8d82e05b22cc7d4ef5" },
      id: 10_001,
      names: { filter: "All of it", owner: "Bentley Cook", people: ADA },
    },
  },
  "api::copy-dashboard": sharing(
    { name: "Roof 2", description: "For us" },
    { dashboard: "Roof" },
    { id: "10000" }
  ),
  "api::create-component": {
    call: {
      body: {
        assigneeType: "PROJECT_LEAD",
        description: "All tiles",
        leadAccountId: "5b10ac8d82e05b22cc7d4ef5",
        name: "Tiles",
        project: "WEB",
      },
      names: { ...project, people: ADA },
    },
    others: { "body.assigneeType": "UNASSIGNED" },
  },
  "api::create-custom-field-option": {
    call: {
      body: {
        options: [
          { disabled: true, value: "Blue" },
          { optionId: "501", value: "Dark" },
        ],
      },
      contextId: 700,
      fieldId: "customfield_10023",
      names: {
        field: "Colour",
        options: ["Red"],
        projects: ["Website (WEB)", "App (APP)"],
      },
    },
    others: { "body.options.1.optionId": "502" },
  },
  "api::create-dashboard": sharing({ description: "For us", name: "Roof" }, {}),
  "api::create-filter": [
    ...sharing({ name: "Ours" }, { scope: "PRIVATE" }),
    {
      call: {
        body: {
          description: "For us",
          favourite: true,
          jql: "project = WEB",
          name: "Ours",
        },
        names: { scope: "PRIVATE" },
      },
    },
  ],
  "api::create-issue": {
    call: {
      body: {
        fields: {
          customfield_10023: { value: "Red" },
          issuetype: { name: "Task" },
          parent: { key: "PROJ-5" },
          project: { key: "WEB" },
          reporter: { accountId: "5b10ac8d82e05b22cc7d4ef5" },
          summary: "Tiles",
        },
        update: { labels: [{ add: "roof" }] },
      },
      names: {
        ...project,
        fields: ["Colour"],
        parent: "The roof",
        people: ADA,
      },
    },
  },
  "api::create-issues": {
    call: {
      body: {
        issueUpdates: [
          {
            fields: {
              customfield_10023: { value: "Red" },
              issuetype: { name: "Task" },
              project: { key: "WEB" },
              summary: "Tiles",
            },
          },
          {
            fields: {
              customfield_10024: 3,
              issuetype: { name: "Bug" },
              project: { key: "APP" },
              summary: "Drip",
            },
          },
        ],
      },
      names: {
        fields: ["Colour", "Points"],
        projects: ["Website", "App"],
      },
    },
  },
  "api::create-or-update-remote-issue-link": {
    call: { body: LINK, issueIdOrKey: ISSUE, names: issue },
  },
  "api::create-plan": {
    call: {
      body: {
        issueSources: [
          { type: "Board", value: 7 },
          { type: "Project", value: 10_000 },
        ],
        leadAccountId: "5b10ac8d82e05b22cc7d4ef5",
        name: "2027",
        scheduling: {
          dependencies: "Sequential",
          estimation: "Days",
          inferredDates: "SprintDates",
        },
      },
      names: { people: ADA, sources: ["Roof", "Website"] },
    },
    others: {
      "body.issueSources.0.type": "Filter",
      "body.issueSources.1.type": "Filter",
      "body.scheduling.dependencies": "Concurrent",
      "body.scheduling.estimation": "Hours",
      "body.scheduling.inferredDates": "None",
    },
  },
  "api::create-plan-only-team": {
    call: {
      body: {
        capacity: 200,
        memberAccountIds: ["5b10ac8d82e05b22cc7d4ef5"],
        name: "Roofers",
        planningStyle: "Scrum",
        sprintLength: 2,
      },
      names: { people: ADA, plan: "2027" },
      planId: 3,
    },
    others: { "body.planningStyle": "Kanban" },
  },
  "api::create-project": [
    {
      call: {
        body: {
          assigneeType: "PROJECT_LEAD",
          categoryId: 10_000,
          description: "The site",
          key: "WEB",
          leadAccountId: "5b10ac8d82e05b22cc7d4ef5",
          name: "Website",
          url: "https://example.com",
        },
        names: { category: "Internal", people: ADA },
      },
      others: { "body.assigneeType": "UNASSIGNED" },
    },
    {
      call: {
        body: {
          key: "WEB",
          leadAccountId: "5b10ac8d82e05b22cc7d4ef5",
          name: "Website",
          projectTemplateKey:
            "com.pyxis.greenhopper.jira:gh-simplified-agility-kanban",
          projectTypeKey: "software",
        },
        names: { people: ADA },
      },
      others: {
        "body.projectTemplateKey":
          "com.pyxis.greenhopper.jira:gh-simplified-agility-scrum",
        "body.projectTypeKey": "business",
      },
    },
  ],
  "api::create-project-category": {
    call: { body: { description: "Ours", name: "Internal" } },
  },
  "api::create-related-work": {
    call: {
      body: {
        category: "Design",
        title: "Sketch",
        url: "https://example.com/s",
      },
      id: "10010",
      names: version,
    },
  },
  "api::create-version": {
    call: {
      body: { ...VERSION, projectId: 10_000 },
      names: { ...project, people: ADA },
    },
  },
  "api::delete-actor": {
    call: {
      group: "roofers",
      id: 10_002,
      names: { ...inRole, people: ADA },
      projectIdOrKey: "WEB",
      user: "5b10ac8d82e05b22cc7d4ef5",
    },
  },
  "api::delete-and-replace-version": {
    call: {
      body: { moveAffectedIssuesTo: 10_011, moveFixIssuesTo: 10_012 },
      id: "10010",
      names: { ...version, affected: "2.1", fixed: "2.2" },
    },
  },
  "api::delete-comment": {
    call: {
      id: "100",
      issueIdOrKey: ISSUE,
      names: { ...issue, author: "Bentley Cook", text: "Looks fine" },
    },
  },
  "api::delete-component": {
    call: {
      id: "10020",
      moveIssuesTo: "10021",
      names: { ...component, other: "Gutters" },
    },
  },
  "api::delete-dashboard": {
    call: {
      id: "10000",
      names: { dashboard: "Roof", seenBy: ["the project Website"] },
    },
  },
  "api::delete-filter": {
    call: {
      id: 10_001,
      names: {
        filter: "All of it",
        owner: "Bentley Cook",
        seenBy: ["the project Website"],
      },
    },
  },
  "api::delete-issue": [
    {
      call: {
        deleteSubtasks: "true",
        issueIdOrKey: ISSUE,
        names: { ...issue, subtasks: [] },
      },
      others: { deleteSubtasks: "false" },
    },
    {
      call: {
        deleteSubtasks: "true",
        issueIdOrKey: "PROJ-4",
        names: { issue: "Big one", subtasks: ["PROJ-3"] },
      },
      instead: {
        deleteSubtasks: {
          deleteSubtasks: "false",
          issueIdOrKey: "PROJ-4",
          names: { issue: "Big one", subtasks: [] },
        },
      },
    },
  ],
  "api::delete-issue-link": {
    call: {
      linkId: "10030",
      names: { link: "Blocks, inward PROJ-1, outward PROJ-2" },
    },
  },
  "api::delete-plan-only-team": {
    call: {
      names: { plan: "2027", team: "Roofers" },
      planId: 3,
      planOnlyTeamId: 4,
    },
  },
  "api::delete-project": {
    call: { names: { ...project, issues: "42" }, projectIdOrKey: "WEB" },
  },
  "api::delete-project-asynchronously": {
    call: { names: { ...project, issues: "42" }, projectIdOrKey: "WEB" },
  },
  "api::delete-related-work": {
    call: {
      names: { ...version, work: "Sketch" },
      relatedWorkId: "w-1",
      versionId: "10010",
    },
  },
  "api::delete-remote-issue-link-by-global-id": {
    call: {
      globalId: "wiki-1",
      issueIdOrKey: ISSUE,
      names: { ...issue, link: ["Roof", "https://example.com/roof"] },
    },
  },
  "api::delete-remote-issue-link-by-id": {
    call: {
      issueIdOrKey: ISSUE,
      linkId: "10040",
      names: { ...issue, link: ["Roof", "https://example.com/roof"] },
    },
  },
  "api::delete-share-permission": {
    call: {
      id: 10_001,
      names: { filter: "All of it", share: "the group roofers" },
      permissionId: 5,
    },
  },
  "api::delete-version": {
    call: {
      id: "10010",
      moveAffectedIssuesTo: "10011",
      moveFixIssuesTo: "10012",
      names: { ...version, affected: "2.1", fixed: "2.2" },
    },
  },
  "api::delete-webhook-by-id": {
    call: {
      body: { webhookIds: [1] },
      names: { webhooks: ["https://example.com/h (comment_created)"] },
    },
  },
  "api::delete-worklog": {
    call: {
      adjustEstimate: "new",
      id: "100",
      increaseBy: "1h",
      issueIdOrKey: ISSUE,
      names: { ...issue, work: "1h by Ada Lovelace" },
      newEstimate: "2d",
      notifyUsers: true,
    },
    others: { adjustEstimate: "leave" },
  },
  "api::do-transition": {
    call: {
      body: {
        fields: { resolution: { name: "Done" } },
        transition: { id: "21" },
        update: { labels: [{ add: "roof" }] },
      },
      issueIdOrKey: ISSUE,
      names: { ...issue, status: "Done", transition: "Finish" },
    },
  },
  "api::duplicate-plan": {
    call: { body: { name: "2028" }, names: { plan: "2027" }, planId: 3 },
  },
  "api::edit-issue": [
    edited,
    {
      call: {
        body: { fields: { summary: "Tiles" } },
        issueIdOrKey: ISSUE,
        names: issue,
        notifyUsers: true,
      },
    },
  ],
  "api::link-issues": {
    call: {
      body: {
        comment: { body: say("See there"), visibility },
        inwardIssue: { key: "PROJ-1" },
        outwardIssue: { key: "PROJ-2" },
        type: { name: "Blocks" },
      },
      names: { ...readBy, inward: TITLE, outward: "Paint the door" },
    },
    others: { "body.comment.visibility.type": "group" },
  },
  "api::merge-versions": {
    call: {
      id: "10010",
      moveIssuesTo: "10011",
      names: { ...version, other: "2.1" },
    },
  },
  "api::move-version": {
    call: { body: { position: "First" }, id: "10010", names: version },
    others: { "body.position": "Last" },
  },
  "api::notify": {
    call: {
      body: {
        subject: "Rain",
        textBody: "It rains in",
        to: {
          assignee: true,
          groups: [{ name: "roofers" }],
          reporter: false,
          users: [{ accountId: "5b10ac8d82e05b22cc7d4ef5" }],
          voters: false,
          watchers: true,
        },
      },
      issueIdOrKey: ISSUE,
      names: { ...issue, people: ADA },
    },
  },
  "api::refresh-webhooks": {
    call: {
      body: { webhookIds: [1] },
      names: { webhooks: ["https://example.com/h (comment_created)"] },
    },
  },
  "api::register-dynamic-webhooks": {
    call: {
      body: {
        url: "https://example.com/h",
        webhooks: [
          {
            events: ["comment_created"],
            fieldIdsFilter: ["summary"],
            issuePropertyKeysFilter: ["done"],
            jqlFilter: "project = WEB",
          },
        ],
      },
    },
    others: { "body.webhooks.0.events.0": "comment_updated" },
  },
  "api::remove-attachment": {
    call: { id: "10050", names: { file: "a.txt" } },
  },
  "api::remove-gadget": {
    call: {
      dashboardId: 10_000,
      gadgetId: 6,
      names: { dashboard: "Roof", gadget: "Open ones" },
    },
  },
  "api::remove-project-category": {
    call: { id: 10_000, names: { category: "Internal" } },
  },
  "api::remove-template": {
    call: {
      names: { project: "Website", template: "Roofs" },
      templateKey: "t-1",
    },
  },
  "api::remove-vote": { call: { issueIdOrKey: ISSUE, names: issue } },
  "api::remove-watcher": {
    call: {
      accountId: "5b10ac8d82e05b22cc7d4ef5",
      issueIdOrKey: ISSUE,
      names: { ...issue, people: ADA },
    },
  },
  "api::reorder-custom-field-options": [
    {
      call: {
        body: { after: "502", customFieldOptionIds: ["501"] },
        contextId: 700,
        fieldId: "customfield_10023",
        names: {
          field: "Colour",
          options: ["Red", "Green"],
          parent: "",
          projects: ["Website (WEB)", "App (APP)"],
        },
      },
    },
    {
      call: {
        body: { customFieldOptionIds: ["501"], position: "First" },
        contextId: 700,
        fieldId: "customfield_10023",
        names: {
          field: "Colour",
          options: ["Red"],
          parent: "",
          projects: ["Website (WEB)", "App (APP)"],
        },
      },
      others: { "body.position": "Last" },
    },
  ],
  "api::reset-columns": {
    call: { id: 10_001, names: { filter: "All of it" } },
  },
  "api::restore": { call: { names: project, projectIdOrKey: "WEB" } },
  "api::save-template": {
    call: {
      body: {
        templateDescription: "For roofs",
        templateFromProjectRequest: {
          projectId: 10_000,
          templateGenerationOptions: {
            enableScreenDelegatedAdminSupport: true,
            enableWorkflowDelegatedAdminSupport: false,
          },
          templateType: "LIVE",
        },
        templateName: "Roofs",
      },
      names: project,
    },
    others: {
      "body.templateFromProjectRequest.templateType": "SNAPSHOT",
    },
  },
  "api::set-actors": {
    call: {
      body: {
        categorisedActors: {
          "atlassian-group-role-actor": ["roofers"],
          "atlassian-user-role-actor": ["5b10ac8d82e05b22cc7d4ef5"],
        },
      },
      id: 10_002,
      names: {
        ...inRole,
        now: ["Bentley Cook (id u-2)", "the group editors"],
        people: ADA,
      },
      projectIdOrKey: "WEB",
    },
  },
  "api::set-banner": {
    call: {
      body: {
        isDismissible: true,
        isEnabled: true,
        message: "Back at ten",
        visibility: "public",
      },
    },
    others: { "body.visibility": "private" },
  },
  "api::set-columns": {
    call: {
      body: { columns: ["summary", "customfield_10023"] },
      id: 10_001,
      names: { dropped: ["Key"], fields: ["Colour"], filter: "All of it" },
    },
    others: { "body.columns.1": "customfield_10024" },
  },
  "api::set-default-share-scope": {
    call: { body: { scope: "AUTHENTICATED" }, names: { scope: "PRIVATE" } },
    others: { "body.scope": "PRIVATE" },
  },
  "api::submit-bulk-delete": {
    call: {
      body: {
        selectedIssueIdsOrKeys: [ISSUE, "PROJ-4"],
        sendBulkNotification: true,
      },
      names: { issues: [TITLE, "Big one"], subtasks: ["PROJ-3"] },
    },
  },
  "api::submit-bulk-edit": bulkEdits,
  "api::submit-bulk-move": {
    call: {
      body: {
        sendBulkNotification: true,
        targetToSourcesMapping: {
          "WEB,10001,PROJ-5": {
            inferClassificationDefaults: true,
            inferFieldDefaults: true,
            inferStatusDefaults: true,
            inferSubtaskTypeDefault: true,
            issueIdsOrKeys: [ISSUE],
          },
        },
      },
      names: {
        ...project,
        issues: [TITLE],
        parent: "The roof",
        type: "Task",
      },
    },
  },
  "api::submit-bulk-transition": {
    call: {
      body: {
        bulkTransitionInputs: [
          { selectedIssueIdsOrKeys: ["PROJ-1"], transitionId: "21" },
          { selectedIssueIdsOrKeys: ["PROJ-2"], transitionId: "11" },
        ],
        sendBulkNotification: true,
      },
      names: {
        ...issues,
        statuses: ["Done", "In Progress"],
        transitions: ["Finish", "Start"],
      },
    },
  },
  "api::toggle-feature-for-project": {
    call: {
      body: { state: "ENABLED" },
      featureKey: "jsw.classic.roadmap",
      names: project,
      projectIdOrKey: "WEB",
    },
    others: { "body.state": "DISABLED" },
  },
  "api::trash-plan": { call: { names: { plan: "2027" }, planId: 3 } },
  "api::unarchive-issues": {
    call: { body: { issueIdsOrKeys: TWO }, names: issues },
  },
  "api::update-comment": {
    call: {
      body: { body: say("Done"), visibility },
      id: "100",
      issueIdOrKey: ISSUE,
      names: {
        ...issue,
        ...restricted,
        author: "Bentley Cook",
        text: "Looks fine",
      },
      notifyUsers: true,
    },
    others: kinds,
  },
  "api::update-component": {
    call: {
      body: {
        assigneeType: "PROJECT_LEAD",
        description: "All tiles",
        leadAccountId: "5b10ac8d82e05b22cc7d4ef5",
        name: "Slates",
      },
      id: "10020",
      names: { ...component, people: ADA },
    },
    others: { "body.assigneeType": "UNASSIGNED" },
  },
  "api::update-custom-field-option": {
    call: {
      body: {
        options: [
          { id: "501", value: "Crimson" },
          { disabled: true, id: "502" },
        ],
      },
      contextId: 700,
      fieldId: "customfield_10023",
      names: {
        field: "Colour",
        options: ["Red", "Green"],
        projects: ["Website (WEB)", "App (APP)"],
      },
    },
  },
  "api::update-dashboard": sharing(
    { description: "For us", name: "Roof 2" },
    {
      dashboard: "Roof",
      editedBy: ["the group editors"],
      seenBy: ["the project Website"],
    },
    { id: "10000" }
  ),
  "api::update-filter": [
    ...sharing(
      { name: "Ours" },
      {
        editedBy: ["the group editors"],
        filter: "All of it",
        seenBy: ["the project Website"],
      },
      { id: 10_001 }
    ),
    {
      call: {
        body: { description: "For us", jql: "project = WEB", name: "Ours" },
        id: 10_001,
        names: { filter: "All of it" },
      },
    },
  ],
  "api::update-gadget": {
    call: {
      body: {
        color: "blue",
        title: "Open ones",
      },
      dashboardId: 10_000,
      gadgetId: 6,
      names: { dashboard: "Roof", gadget: "Open ones" },
    },
  },
  "api::update-project": {
    call: {
      body: {
        assigneeType: "PROJECT_LEAD",
        categoryId: 10_000,
        description: "The site",
        key: "SITE",
        leadAccountId: "5b10ac8d82e05b22cc7d4ef5",
        name: "Site",
        url: "https://example.com",
      },
      names: { ...project, category: "Internal", people: ADA },
      projectIdOrKey: "WEB",
    },
    others: { "body.assigneeType": "UNASSIGNED" },
  },
  "api::update-project-category": {
    call: {
      body: { description: "Ours", name: "In-house" },
      id: 10_000,
      names: { category: "Internal" },
    },
  },
  "api::update-project-email": {
    call: {
      body: { emailAddress: "roof@example.com" },
      names: { ...project, now: "jira@example.com" },
      projectId: 10_000,
    },
  },
  "api::update-related-work": {
    call: {
      body: {
        category: "Design",
        relatedWorkId: "w-1",
        title: "Sketch 2",
        url: "https://example.com/s",
      },
      id: "10010",
      names: { ...version, work: "Sketch" },
    },
  },
  "api::update-remote-issue-link": {
    call: {
      body: LINK,
      issueIdOrKey: ISSUE,
      linkId: "10040",
      names: { ...issue, link: ["Roof", "https://example.com/roof"] },
    },
  },
  "api::update-version": {
    call: { body: VERSION, id: "10010", names: { ...version, people: ADA } },
  },
  "api::update-worklog": [
    {
      call: {
        adjustEstimate: "new",
        body: { comment: say("Tiles"), timeSpent: "1h", visibility },
        id: "100",
        issueIdOrKey: ISSUE,
        names: { ...issue, ...restricted, work: "1h by Ada Lovelace" },
        newEstimate: "2d",
      },
      others: { ...kinds, adjustEstimate: "leave" },
    },
    {
      call: {
        body: { timeSpentSeconds: 3600, visibility },
        id: "100",
        issueIdOrKey: ISSUE,
        names: { ...issue, ...restricted, work: "1h by Ada Lovelace" },
        notifyUsers: true,
      },
      others: kinds,
    },
    {
      call: {
        body: { started: "2027-01-01T09:00:00.000+0000", visibility },
        id: "100",
        issueIdOrKey: ISSUE,
        names: { ...issue, ...restricted, work: "1h by Ada Lovelace" },
      },
      others: kinds,
    },
  ],
} satisfies Readonly<Record<string, Example | readonly Example[]>>;

/** The same for the functions written by hand, by their ids without the worker's name. */
export const byHand = {
  "comments::create": {
    call: {
      key: ISSUE,
      names: { ...issue, ...readBy, people: ADA },
      text: "Done [~accountid:5b10ac8d82e05b22cc7d4ef5]",
    },
    others: { text: "Gone [~accountid:5b10ac8d82e05b22cc7d4ef5]" },
  },
  "comments::delete": {
    call: {
      id: "100",
      key: ISSUE,
      names: { ...issue, author: "Bentley Cook", text: "Looks fine" },
    },
  },
  "comments::update": [
    {
      call: {
        id: "100",
        key: ISSUE,
        names: {
          ...issue,
          ...restricted,
          author: "Bentley Cook",
          text: "Looks fine",
        },
        text: "Done",
      },
    },
    {
      call: {
        id: "100",
        key: ISSUE,
        names: {
          ...issue,
          ...restricted,
          author: "Bentley Cook",
          text: "Looks fine",
        },
        text_adf: say("Done"),
      },
    },
  ],
  "issues::create": {
    call: {
      assignee_id: "5b10ac8d82e05b22cc7d4ef5",
      description: "It drips",
      due_date: "2027-01-15",
      fields: { customfield_10023: { value: "Red" } },
      issue_type: "Task",
      labels: ["roof"],
      names: {
        ...project,
        fields: ["Colour"],
        parent: "The roof",
        people: ADA,
      },
      parent: "PROJ-5",
      priority: "High",
      project: "WEB",
      summary: "Tiles",
    },
  },
  "issues::delete": {
    call: {
      delete_subtasks: true,
      key: ISSUE,
      names: { ...issue, subtasks: [] },
    },
  },
  "issues::transition": {
    call: {
      comment: "Dry now",
      fields: { resolution: { name: "Done" } },
      key: ISSUE,
      names: { ...issue, ...readBy, status: "Done", transition: "Finish" },
      to: "21",
    },
  },
  "issues::update": [
    {
      call: {
        assignee_id: "5b10ac8d82e05b22cc7d4ef5",
        description: "It drips",
        due_date: "2027-01-15",
        fields: { customfield_10023: { value: "Red" } },
        key: ISSUE,
        labels: ["roof"],
        names: { ...issue, dropped: [], fields: ["Colour"], people: ADA },
        priority: "High",
        summary: "Tiles",
      },
    },
    {
      call: {
        description_adf: say("It drips"),
        key: ISSUE,
        names: issue,
        unchanged_since: "2026-12-08",
      },
    },
    {
      call: {
        add_labels: ["roof"],
        key: ISSUE,
        names: issue,
        remove_labels: ["dry"],
      },
    },
  ],
  "worklogs::add": {
    call: {
      adjust_estimate: "auto",
      comment: "Tiles",
      key: ISSUE,
      names: issue,
      started: "2027-01-01T09:00:00Z",
      time_spent: "1h",
    },
    others: {
      adjust_estimate: "leave",
      started: "2027-01-02T09:00:00Z",
      time_spent: "2h",
    },
  },
} satisfies Readonly<Record<string, Example | readonly Example[]>>;
