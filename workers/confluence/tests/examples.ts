// One full call of every function that asks: each field it takes has a value, and each thing it
// names by id has its name. tests/lines.test.ts changes them field by field.
import type { Given } from "atlassian";
import type { Example } from "atlassian/testing";
import { Predicate } from "effect";
import type { Schema } from "effect";

import { formattingOf } from "../src/formatting.ts";
import { OPENS } from "../src/names/access.ts";
import { holdsOf } from "../src/texts.ts";

/** What stands on every page the examples change: an excerpt, which a line cannot show. */
export const PAGE_TEXT =
  '<p>It drips and drips</p><ac:structured-macro ac:name="excerpt"><ac:rich-text-body><p>Dry</p></ac:rich-text-body></ac:structured-macro>';
export const HOLDS = holdsOf(PAGE_TEXT) ?? [];
export const FORMATTING = formattingOf(PAGE_TEXT) ?? [];
/** What a page has that a new text of paragraphs replaces. */
const HELD = { formatting: FORMATTING, holds: HOLDS, status: "current" };
/** The id of a page and a post with nothing in them but a paragraph. */
export const PLAIN_ID = "104";
/** What the draft the examples publish says, and whom it tells once it is out. */
export const DRAFT_TEXT =
  '<p>Mind the beam, <ac:link><ri:user ri:account-id="u-1" /></ac:link></p>';
/** Another thing the page could hold: which one it is shows by its name, not by its mark. */
const OTHERS_HELD = { "names.holds.0": "macro include 0123456789ab" };

const SPACE = "Engineering";
/** What a place in the space something is in already is called. */
const SAME = "the same space";
const ADA = "Ada Lovelace";
const page = { space: SPACE, title: "Roof" };

const isRecord = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  Predicate.isObject(value);

/** Several objects as one, a later one's fields over an earlier one's. */
export const joined = (...parts: readonly Schema.JsonObject[]): Given =>
  Object.fromEntries(parts.flatMap((part) => Object.entries(part)));

const storage = (value: string) => ({ representation: "storage", value });
const document = JSON.stringify({
  content: [{ content: [{ text: "Dry", type: "text" }], type: "paragraph" }],
  type: "doc",
  version: 1,
});
const adf = { representation: "atlas_doc_format", value: document };

/** A call with a text: another text has to be one too, and another format has another text. */
const texted = (
  call: Given,
  body: Schema.JsonObject,
  more: Omit<Example, "call"> = {}
): Example => ({
  ...more,
  call: joined(call, {
    body: joined(body, { body: storage("<p>It drips</p>") }),
  }),
  instead: {
    ...more.instead,
    "body.body.representation": joined(call, {
      body: joined(body, { body: adf }),
    }),
  },
  others: { ...more.others, "body.body.value": "<p>It pours</p>" },
});

const NEXT = { message: "Wetter", number: 5 };
const DRAFT = { "body.status": "draft" };

const user = { principalId: "u-1", principalType: "user" };
const group = { principalId: "g-1", principalType: "group" };
const LISTED = ["Bentley can edit", "the group editors can view"];
const KINDS = {
  "blog-post": 201,
  database: 401,
  folder: 501,
  page: 101,
  slide: 1101,
  whiteboard: 301,
} as const;

/** Who can see or edit one kind of thing: four functions. */
const accessTo = (kind: string, id: number) => {
  const names = joined(page, { state: "VIEW_RESTRICTED" });
  const adding = {
    body: {
      permissions: [
        { operation: "read", principals: [user] },
        { operation: "update", principals: [group] },
      ],
    },
    id,
  };
  const named = { groups: ["editors"], people: [ADA] };
  const kindOf = {
    "body.permissions.0.principals.0.principalType": "stranger",
    "body.permissions.1.principals.0.principalType": "stranger",
  };
  // Of what kind somebody is cannot change alone: their name is looked up by it.
  const others = (names_: Schema.JsonObject) =>
    Object.fromEntries(
      Object.keys(kindOf).map((path) => [
        path,
        joined(adding, {
          body: { permissions: [{ operation: "read", principals: [group] }] },
          names: names_,
        }),
      ])
    );
  const less = { groups: ["editors"], people: undefined };
  const without = (fields: Schema.JsonObject) => joined(names, fields);
  return {
    [`api::add-${kind}-permissions`]: {
      call: joined(adding, {
        names: joined(names, named, {
          had: ["can edit", "nothing"],
          keeps: [],
          opens: [],
        }),
      }),
      instead: others(without({ groups: less.groups, had: ["nothing"] })),
      others: {
        "body.permissions.0.operation": "update",
        "body.permissions.1.operation": "read",
      },
    },
    [`api::delete-${kind}-permissions`]: [
      {
        call: {
          id,
          names: joined(names, {
            listed: [`${ADA} can edit`],
            opens: [],
            people: [ADA],
          }),
          operation: "update",
          "principal-id": "u-1",
          "principal-type": "user",
        },
        instead: {
          "principal-type": {
            id,
            names: joined(names, {
              groups: ["editors"],
              listed: [LISTED[1] ?? ""],
              opens: [],
            }),
            operation: "update",
            "principal-id": "g-1",
            "principal-type": "group",
          },
        },
        others: { operation: "read" },
      },
      {
        call: {
          id,
          names: joined(names, { listed: LISTED, opens: [OPENS] }),
        },
      },
    ],
    [`api::set-${kind}-permissions`]: [
      {
        call: joined(adding, {
          names: joined(names, named, {
            had: ["can edit", "nothing"],
            loses: ["Bentley can edit"],
          }),
        }),
        instead: others(
          without({
            groups: less.groups,
            had: ["nothing"],
            loses: ["Bentley can edit"],
          })
        ),
        others: {
          "body.permissions.0.operation": "update",
          "body.permissions.1.operation": "read",
        },
      },
      {
        call: {
          body: { permissions: [] },
          id,
          names: joined(names, { loses: LISTED, opens: [OPENS] }),
        },
        instead: {
          "body.permissions": joined(adding, {
            names: joined(names, named, {
              had: ["can edit", "nothing"],
              loses: ["Bentley can edit"],
            }),
          }),
        },
      },
    ],
    [`api::set-${kind}-restriction-state`]: {
      call: {
        body: { state: "OPEN" },
        id,
        names: joined(names, { listed: LISTED }),
      },
      others: { "body.state": "EDIT_RESTRICTED" },
    },
  } satisfies Readonly<Record<string, Example | readonly Example[]>>;
};

/** How confidential one kind of thing is: two functions. Only pages and posts have drafts. */
const levelOf = (kind: string, id: number) => {
  const names = joined(page, { now: "Internal" });
  const hasDraft = kind === "blog-post" || kind === "page";
  const status = hasDraft ? { others: DRAFT } : {};
  return {
    [`api::post-${kind}-classification-level`]: {
      ...status,
      call: {
        body: { status: "current" },
        id,
        names: joined(names, { level: "Public" }),
      },
    },
    [`api::put-${kind}-classification-level`]: {
      ...status,
      call: {
        body: { id: "l-2", status: "current" },
        id,
        names: joined(names, { level: "Secret" }),
      },
    },
  };
};

const ofKinds = <T>(
  each: (kind: string, id: number) => Readonly<Record<string, T>>,
  ...left: readonly string[]
): Readonly<Record<string, T>> =>
  Object.fromEntries(
    Object.entries(KINDS)
      .filter(([kind]) => !left.includes(kind))
      .flatMap(([kind, id]) => Object.entries(each(kind, id)))
  );

const FILE = {
  base64: Buffer.from("drip").toString("base64"),
  content_type: "text/plain",
  name: "drip.txt",
};
const upload = {
  call: {
    files: [FILE],
    form: { comment: "Listen", minorEdit: "true" },
    id: "101",
    names: page,
    status: "current",
  },
  others: { "form.minorEdit": "false", status: "draft" },
};

const TREE = { parentId: "102", spaceId: "65537", title: "Attic" };
const inTree = { parent: "Plans", space: SPACE };
const watch = { accountId: "u-1" };
const watched = { people: [ADA] };
const comment = {
  author: "Bentley",
  on: "Roof",
  space: SPACE,
  text: "Looks fine",
};
const replying = {
  author: "Bentley",
  replyOn: "Roof",
  replySpace: SPACE,
  text: "Looks fine",
};
const COPIES = {
  copyAttachments: true,
  copyCustomContents: true,
  copyLabels: true,
  copyPermissions: true,
  copyProperties: true,
};
const DESCRIBED = { plain: { representation: "plain", value: "All of it" } };
const TEMPLATE = {
  body: { storage: storage("<p>Date:</p>") },
  description: "For meetings",
  labels: [{ id: "9", label: "meeting", name: "meeting", prefix: "global" }],
  name: "Notes",
  space: { key: "ENG" },
  templateType: "page",
};
/** Everybody of a kind at once gets into a space. */
const FOR_ALL = {
  body: [
    {
      principal: {
        principalId: "anonymous-users",
        principalType: "ACCESS_CLASS",
      },
      roleId: "r-1",
    },
  ],
  id: 65_537,
  names: {
    can: ["Can read"],
    now: ["none"],
    roles: ["Viewer"],
    space: SPACE,
  },
};
/** A template's label says its name twice, so another label is another whole call. */
const otherLabel = (call: Given) => {
  const other = joined(call, {
    body: joined(TEMPLATE, isRecord(call.body) ? call.body : {}, {
      labels: [{ id: "9", label: "plan", name: "plan", prefix: "global" }],
    }),
  });
  return { "body.labels.0.label": other, "body.labels.0.name": other };
};
const newTemplate = { body: TEMPLATE, names: { space: SPACE } };
const changedTemplate = {
  body: joined(TEMPLATE, { templateId: "t-1" }),
  names: {
    about: "For anything",
    key: "ENG",
    loses: ["old"],
    space: SPACE,
    title: "Old notes",
  },
};
const published = {
  call: {
    body: {
      ancestors: [{ id: "102" }],
      space: { key: "ENG" },
      status: "current",
      title: "Attic",
      type: "page",
      version: { number: 1 },
    },
    draftId: "103",
    names: {
      mentioned: [ADA],
      parent: "Plans",
      space: SPACE,
      stored: DRAFT_TEXT,
      title: "Attic draft",
    },
    status: "draft",
  },
  others: { "names.stored": DRAFT_TEXT.replace("Mind", "Bend") },
};
const statused = {
  call: {
    body: { color: "#57d9a3", name: "Ready" },
    id: "101",
    names: joined(page, { now: "Rough draft" }),
    status: "current",
  },
  others: { status: "draft" },
};

/** A change of a page that leaves its text as it is. */
const movingOrGiving = (
  body: Schema.JsonObject,
  names: Schema.JsonObject
): Example =>
  texted(
    {
      id: 101,
      names: joined(page, HELD, names),
    },
    joined(
      {
        id: "101",
        status: "current",
        title: "Attic",
        version: { number: 5 },
      },
      body
    ),
    { others: { ...DRAFT, ...OTHERS_HELD } }
  );

const smartLink = joined(page, { kind: "smart link", listed: LISTED });
/** Changes of a smart link's lists; `leaves` is what one that replaces them says beside. */
const restricting = (
  leaves: (loses: readonly string[], opens: readonly string[]) => Given
): readonly Example[] => {
  const viewing = {
    body: [
      {
        operation: "read",
        restrictions: {
          group: { results: [{ id: "g-1", type: "group" }] },
          user: [{ accountId: "u-1", type: "known" }],
        },
      },
    ],
    id: "901",
    names: joined(
      smartLink,
      { groups: ["editors"], people: [ADA] },
      leaves([], [])
    ),
  };
  const editing = {
    body: [{ operation: "update", restrictions: { user: { results: [] } } }],
    id: "901",
    names: joined(smartLink, leaves(["Bentley can edit"], [OPENS])),
  };
  return [
    { call: viewing, others: { "body.0.operation": "update" } },
    {
      call: editing,
      instead: {
        "body.0.restrictions.user.results": {
          body: [
            {
              operation: "update",
              restrictions: { user: { results: [{ accountId: "u-1" }] } },
            },
          ],
          id: "901",
          names: joined(
            smartLink,
            { people: [ADA] },
            leaves(["Bentley can edit"], [])
          ),
        },
      },
      others: { "body.0.operation": "read" },
    },
  ];
};
const oneSmartLink = joined(page, { kind: "smart link" });
/** One right of somebody, given or taken; `more` is what taking it says beside. */
const oneRight = (more: Given = {}): Example => ({
  call: {
    accountId: "u-1",
    id: "901",
    names: joined(oneSmartLink, { people: [ADA] }, more),
    operationKey: "read",
  },
  others: { operationKey: "update" },
});
const groupRight = (more: Given = {}): Example => ({
  call: {
    groupId: "g-1",
    id: "901",
    names: joined(oneSmartLink, { groups: ["editors"] }, more),
    operationKey: "read",
  },
  others: { operationKey: "update" },
});

/** How a page or a post looks: three functions, each for an emoji, a width and a header image. */
export const PICTURE = "0f3c1a2b-1111-4222-8333-444455556666";
const looking = (kind: string, id: number) => {
  const at = { [`${kind}-id`]: id };
  const emoji = { key: "emoji-title-published", value: "1f3e0" };
  const width = { key: "content-appearance-published", value: "full-width" };
  const header = {
    key: "cover-picture-id-published",
    value: { id: PICTURE, position: 50 },
  };
  const pictured = joined(page, { picture: "roof.png" });
  const otherKey = { "body.key": "emoji-title-draft" };
  // Another picture is another file, by another name.
  const linked = {
    ...at,
    body: joined(header, {
      value: { id: "https://images.unsplash.com/roof", position: 50 },
    }),
    names: page,
  };
  return {
    [`api::create-${kind}-property`]: [
      { call: { ...at, body: emoji, names: page }, others: otherKey },
      {
        call: { ...at, body: width, names: page },
        others: {
          "body.key": "content-appearance-draft",
          "body.value": "default",
        },
      },
      {
        call: { ...at, body: header, names: pictured },
        instead: { "body.value.id": linked },
        others: { "body.key": "cover-picture-id-draft" },
      },
    ],
    [`api::delete-${kind}-property-by-id`]: {
      call: {
        ...at,
        names: joined(page, { property: emoji.key }),
        "property-id": 9001,
      },
      others: { "names.property": "emoji-title-draft" },
    },
    [`api::update-${kind}-property-by-id`]: {
      call: {
        ...at,
        body: joined(emoji, { version: { message: "Home", number: 3 } }),
        names: joined(page, { property: emoji.key }),
        "property-id": 9001,
      },
      instead: Object.fromEntries(
        ["body.key", "names.property"].map((path) => [
          path,
          {
            ...at,
            body: joined(emoji, {
              key: "emoji-title-draft",
              version: { message: "Home", number: 3 },
            }),
            names: joined(page, { property: "emoji-title-draft" }),
            "property-id": 9001,
          },
        ])
      ),
    },
  } satisfies Readonly<Record<string, Example | readonly Example[]>>;
};

/** The fields of a database, one of each kind that takes a value, and one of its rows. */
export const FIELD = {
  count: "00000000-0000-4000-8000-000000000003",
  done: "00000000-0000-4000-8000-000000000004",
  due: "00000000-0000-4000-8000-000000000005",
  state: "00000000-0000-4000-8000-000000000002",
  task: "00000000-0000-4000-8000-000000000001",
} as const;
export const OPTION = {
  open: "00000000-0000-4000-8000-0000000000a1",
  wet: "00000000-0000-4000-8000-0000000000a2",
} as const;
export const ROW = "00000000-0000-4000-8000-0000000000f1";
const cells = {
  [FIELD.task]: { plain: "Fix", type: "text" },
  [FIELD.state]: { type: "select", value: [{ id: OPTION.wet }] },
};
const others = {
  [FIELD.count]: { type: "number", value: "3" },
  [FIELD.done]: { type: "checkbox", value: true },
  [FIELD.due]: { type: "date", value: "2027-01-05" },
};
const adding = (values: Schema.Json, names: Schema.JsonObject) => ({
  body: { entries: [{ values }] },
  id: "401",
  names: joined(page, names),
});
const changing = (values: Schema.Json, names: Schema.JsonObject) => ({
  body: { entries: [{ id: ROW, values }] },
  id: "401",
  names: joined(page, { rows: ["Mend"] }, names),
});
const opened = joined(cells, {
  [FIELD.state]: { type: "select", value: [{ id: OPTION.open }] },
});
const VALUE = "body.entries.0.values";
/** A value's kind goes with its field, and an option with its label: each changes as a whole call. */
const inRows = (
  one: Given,
  other: Given,
  chosen: Given
): readonly Example[] => {
  const kinds = (fields: readonly string[], instead: Given) =>
    Object.fromEntries(
      fields.map((field) => [`${VALUE}.${field}.type`, instead])
    );
  return [
    {
      call: one,
      instead: {
        ...kinds([FIELD.task, FIELD.state], other),
        [`${VALUE}.${FIELD.state}.value.0.id`]: chosen,
      },
    },
    {
      call: other,
      instead: kinds([FIELD.count, FIELD.done, FIELD.due], one),
    },
  ];
};
const place = { from: 3, pointer: "/content/0/content/0/text", to: 15 };
const redacted = (id: number) => ({
  call: {
    body: {
      body: { redactions: [joined(place, { reason: "A key" })] },
      cleanHistory: true,
      createdAt: "2026-12-24T10:00:00.000Z",
      title: { redactions: [joined(place, { reason: "A name", to: 5 })] },
      versionNumber: 2,
    },
    id,
    names: page,
  },
});

export const examples = {
  ...ofKinds(accessTo),
  ...ofKinds(levelOf, "folder", "slide"),
  "api-v1::add-content-watcher": {
    call: { ...watch, contentId: "101", names: joined(page, watched) },
  },
  "api-v1::add-group-to-content-restriction-by-group-id": groupRight({
    shuts: [],
  }),
  "api-v1::add-label-watcher": {
    call: { ...watch, labelName: "roof", names: watched },
  },
  "api-v1::add-labels-to-content": [
    {
      call: {
        body: [
          { name: "roof", prefix: "global" },
          { name: "wet", prefix: "team" },
        ],
        id: "101",
        names: page,
      },
    },
    {
      call: { body: { name: "roof", prefix: "my" }, id: "101", names: page },
    },
  ],
  "api-v1::add-labels-to-space": {
    call: {
      body: [{ name: "roof", prefix: "global" }],
      names: { space: SPACE },
      spaceKey: "ENG",
    },
  },
  "api-v1::add-permission-to-space": [
    {
      call: {
        body: {
          operation: { key: "delete", target: "page" },
          subject: { identifier: "u-1", type: "user" },
        },
        names: { people: [ADA], space: SPACE },
        spaceKey: "ENG",
      },
      instead: {
        "body.subject.type": {
          body: {
            operation: { key: "delete", target: "page" },
            subject: { identifier: "g-1", type: "group" },
          },
          names: { groups: ["editors"], space: SPACE },
          spaceKey: "ENG",
        },
      },
      others: {
        "body.operation.key": "create",
        "body.operation.target": "blogpost",
      },
    },
  ],
  "api-v1::add-restrictions": restricting(() => ({})),
  "api-v1::add-space-watcher": {
    call: {
      ...watch,
      names: joined(watched, { space: SPACE }),
      spaceKey: "ENG",
    },
  },
  "api-v1::add-user-to-content-restriction": oneRight({ shuts: [] }),
  "api-v1::archive-pages": {
    call: {
      body: {
        pages: [{ id: 101 }, { id: 102 }],
        suppressNotifications: true,
      },
      names: {
        spaces: [SPACE, SPACE],
        titles: ["Roof", "Plans"],
        under: ["3", "2"],
      },
    },
  },
  "api-v1::copy-page": [
    {
      call: {
        body: {
          ...COPIES,
          destination: { type: "parent_page", value: "102" },
          pageTitle: "Roof again",
        },
        id: "101",
        names: joined(page, { target: "Plans", targetSpace: SAME }),
      },
      others: { "body.destination.type": "existing_page" },
    },
    {
      call: {
        body: { destination: { type: "space", value: "DOCS" } },
        id: "101",
        names: joined(page, { target: "Documentation" }),
      },
      instead: {
        "body.destination.type": {
          body: { destination: { type: "parent_content", value: "102" } },
          id: "101",
          names: joined(page, { target: "Plans", targetSpace: SAME }),
        },
      },
    },
  ],
  "api-v1::copy-page-hierarchy": {
    call: {
      body: {
        ...COPIES,
        copyDescendants: true,
        destinationPageId: "102",
        titleOptions: { prefix: "Old ", replace: "Wall", search: "Roof" },
      },
      id: "101",
      names: joined(page, { below: "2", target: "Plans", targetSpace: SAME }),
    },
  },
  "api-v1::create-attachment": upload,
  "api-v1::create-content-template": {
    call: newTemplate,
    instead: otherLabel(newTemplate),
    others: { "body.body.storage.value": "<p>Place:</p>" },
  },
  "api-v1::create-or-update-attachments": upload,
  "api-v1::create-private-space": {
    call: {
      body: {
        alias: "attic",
        description: DESCRIBED,
        key: "ATT",
        name: "Attic",
      },
    },
  },
  "api-v1::create-space": {
    call: {
      body: {
        alias: "attic",
        description: DESCRIBED,
        key: "ATT",
        name: "Attic",
      },
    },
  },
  "api-v1::delete-content-version": {
    call: {
      id: "101",
      names: joined(page, { day: "2026-12-01T10:00:00.000Z" }),
      versionNumber: 2,
    },
  },
  "api-v1::delete-label-from-space": {
    call: {
      name: "roof",
      names: { space: SPACE },
      prefix: "team",
      spaceKey: "ENG",
    },
  },
  "api-v1::delete-page-tree": {
    call: { id: "101", names: joined(page, { below: "2" }) },
  },
  "api-v1::delete-restrictions": {
    call: { id: "901", names: joined(smartLink, { opens: [OPENS] }) },
  },
  "api-v1::delete-space": {
    call: { names: { pages: "42", space: SPACE }, spaceKey: "ENG" },
  },
  "api-v1::move-page": {
    call: {
      names: joined(page, { below: "2", target: "Plans", targetSpace: SAME }),
      pageId: "101",
      position: "append",
      targetId: "102",
    },
    others: { position: "before" },
  },
  "api-v1::publish-legacy-draft": published,
  "api-v1::publish-shared-draft": published,
  "api-v1::remove-content-state": {
    call: { id: "101", names: statused.call.names, status: "current" },
    others: { status: "draft" },
  },
  "api-v1::remove-content-watcher": {
    call: { ...watch, contentId: "101", names: joined(page, watched) },
  },
  "api-v1::remove-group-from-content-restriction": groupRight({
    opens: [OPENS],
  }),
  "api-v1::remove-label-from-content": {
    call: { id: "101", label: "roof", names: page },
  },
  "api-v1::remove-label-from-content-using-query-parameter": {
    call: { id: "101", name: "roof/wet", names: page },
  },
  "api-v1::remove-label-watcher": {
    call: { ...watch, labelName: "roof", names: watched },
  },
  "api-v1::remove-permission": {
    call: {
      id: 77,
      names: { right: "the group editors: delete page", space: SPACE },
      spaceKey: "ENG",
    },
  },
  "api-v1::remove-space-watch": {
    call: {
      ...watch,
      names: joined(watched, { space: SPACE }),
      spaceKey: "ENG",
    },
  },
  "api-v1::remove-template": {
    call: {
      contentTemplateId: "t-1",
      names: { space: SPACE, title: "Old notes" },
    },
  },
  "api-v1::remove-user-from-content-restriction": oneRight({ opens: [] }),
  "api-v1::reset-space-theme": {
    call: { names: { now: "dark", space: SPACE }, spaceKey: "ENG" },
  },
  "api-v1::restore-content-version": {
    call: {
      body: {
        operationKey: "restore",
        params: { message: "Better", restoreTitle: true, versionNumber: 2 },
      },
      id: "101",
      names: joined(page, { day: "2026-12-01T10:00:00.000Z", now: "4" }),
    },
  },
  "api-v1::set-content-state": statused,
  "api-v1::set-space-theme": {
    call: {
      body: { themeKey: "light" },
      names: { now: "dark", space: SPACE },
      spaceKey: "ENG",
    },
  },
  "api-v1::update-attachment-data": {
    call: {
      attachmentId: "att7",
      files: [FILE],
      form: { comment: "Listen", minorEdit: "true" },
      id: "101",
      names: joined(page, { file: "roof.png" }),
    },
    others: { "form.minorEdit": "false" },
  },
  "api-v1::update-attachment-properties": [
    {
      call: {
        attachmentId: "att7",
        body: {
          container: { id: "102", type: "page" },
          id: "att7",
          type: "attachment",
          version: { minorEdit: true, number: 2, when: "2026-12-24" },
        },
        id: "101",
        names: joined(page, {
          file: "roof.png",
          target: "Plans",
          targetSpace: SAME,
        }),
      },
      others: { "body.container.type": "blogpost" },
    },
    {
      call: {
        attachmentId: "att7",
        body: {
          id: "att7",
          metadata: { mediaType: "image/png" },
          title: "attic.png",
          type: "attachment",
          version: { minorEdit: true, number: 2, when: "2026-12-24" },
        },
        id: "101",
        names: joined(page, { file: "roof.png" }),
      },
    },
  ],
  "api-v1::update-content-template": {
    call: changedTemplate,
    instead: otherLabel(changedTemplate),
    others: { "body.body.storage.value": "<p>Place:</p>" },
  },
  "api-v1::update-restrictions": restricting((loses, opens) => ({
    loses,
    opens,
  })),
  "api-v1::update-space": {
    call: {
      body: {
        description: DESCRIBED,
        homepage: { id: "101" },
        name: "Builders",
        status: "archived",
      },
      names: { home: "Roof", space: SPACE },
      spaceKey: "ENG",
    },
    others: { "body.status": "current" },
  },
  "api-v1::update-space-settings": {
    call: {
      body: { contentMode: "compact", routeOverrideEnabled: true },
      names: { space: SPACE },
      spaceKey: "ENG",
    },
    others: { "body.contentMode": "standard" },
  },
  "api::create-blog-post": texted(
    { names: { space: SPACE }, private: true },
    {
      createdAt: "2026-12-24",
      spaceId: "65537",
      status: "current",
      title: "News",
    },
    { others: DRAFT }
  ),
  "api::create-database": {
    call: { body: TREE, names: inTree, private: true },
  },
  "api::create-database-entries": inRows(
    adding(cells, { fields: ["Task", "State"], options: ["Wet"] }),
    adding(others, { fields: ["Count", "Done", "Due"] }),
    adding(opened, { fields: ["Task", "State"], options: ["Open"] })
  ),
  "api::create-folder": { call: { body: TREE, names: inTree } },
  "api::create-footer-comment": [
    texted({ names: { on: "Roof", space: SPACE } }, { pageId: "101" }),
    texted({ names: { on: "Roof", space: SPACE } }, { blogPostId: "201" }),
    texted(
      { names: { on: "roof.png", space: SPACE } },
      { attachmentId: "att7" }
    ),
    texted({ names: replying }, { parentCommentId: "601" }),
  ],
  "api::create-inline-comment": [
    texted(
      { names: { on: "Roof", space: SPACE } },
      {
        inlineCommentProperties: {
          textSelection: "drips",
          textSelectionMatchCount: 2,
          textSelectionMatchIndex: 1,
        },
        pageId: "101",
      }
    ),
    texted(
      { names: { on: "Roof", space: SPACE } },
      {
        blogPostId: "201",
        inlineCommentProperties: { textSelection: "drips" },
      }
    ),
    texted({ names: replying }, { parentCommentId: "701" }),
  ],
  "api::create-page": [
    texted(
      { names: inTree, private: true },
      joined(TREE, { status: "current", subtype: "live" }),
      { others: DRAFT }
    ),
    texted(
      { names: { space: SPACE }, "root-level": true },
      { spaceId: "65537", title: "Attic" }
    ),
  ],
  "api::create-smart-link": {
    call: {
      body: joined(TREE, { embedUrl: "https://example.com/roof" }),
      names: inTree,
    },
  },
  "api::create-space": {
    call: {
      body: {
        alias: "attic",
        createPrivateSpace: true,
        description: { representation: "plain", value: "All of it" },
        key: "ATT",
        name: "Attic",
      },
    },
  },
  "api::create-whiteboard": {
    call: {
      body: joined(TREE, { locale: "de-DE", templateKey: "timeline" }),
      names: inTree,
      private: true,
    },
    others: { "body.locale": "cs-CZ", "body.templateKey": "workflow" },
  },
  "api::delete-attachment": {
    call: {
      id: 7,
      names: { file: "roof.png", on: "Roof", space: SPACE },
      purge: true,
    },
  },
  "api::delete-blog-post": [
    { call: { id: 201, names: page, purge: true } },
    { call: { draft: true, id: 201, names: page } },
  ],
  "api::delete-database": {
    call: { id: 401, names: joined(page, { under: "0" }) },
  },
  "api::delete-folder": {
    call: { id: 501, names: joined(page, { under: "3" }) },
  },
  "api::delete-footer-comment": {
    call: { "comment-id": 601, names: joined(comment, { replies: "2" }) },
  },
  "api::delete-inline-comment": {
    call: { "comment-id": 701, names: joined(comment, { replies: "0" }) },
  },
  "api::delete-page": [
    {
      call: { id: 101, names: joined(page, { under: "3" }) },
    },
    {
      call: { id: 101, names: page, purge: true },
      instead: {
        purge: { id: 101, names: joined(page, { under: "0" }), purge: false },
      },
    },
    {
      call: { draft: true, id: 101, names: page },
      instead: {
        draft: { draft: false, id: 101, names: joined(page, { under: "0" }) },
      },
    },
  ],
  "api::delete-smart-link": {
    call: { id: 901, names: joined(page, { under: "0" }) },
  },
  "api::delete-space-default-classification-level": {
    call: { id: 65_537, names: { now: "Public", space: SPACE } },
  },
  "api::delete-whiteboard": {
    call: { id: 301, names: joined(page, { under: "0" }) },
  },
  "api::invite-by-email": {
    call: { body: { emails: ["ada@example.com", "bentley@example.com"] } },
  },
  "api::put-space-default-classification-level": {
    call: {
      body: { id: "l-2" },
      id: 65_537,
      names: { level: "Secret", now: "Public", space: SPACE },
    },
  },
  "api::set-space-role-assignments": [
    {
      instead: {
        "body.0.principal.principalType": FOR_ALL,
        "body.1.principal.principalType": FOR_ALL,
      },
      call: {
        body: [
          {
            principal: { principalId: "u-1", principalType: "USER" },
            roleId: "r-1",
          },
          { principal: { principalId: "g-1", principalType: "GROUP" } },
        ],
        id: 65_537,
        names: {
          groups: ["editors"],
          now: ["none", "Admin"],
          people: [ADA],
          roles: ["Viewer"],
          space: SPACE,
        },
      },
    },
    {
      call: FOR_ALL,
      instead: {
        "body.0.principal.principalType": {
          body: [{ principal: { principalId: "g-1", principalType: "GROUP" } }],
          id: 65_537,
          names: { groups: ["editors"], now: ["Admin"], space: SPACE },
        },
      },
      others: { "body.0.principal.principalId": "all-licensed-users" },
    },
  ],
  "api::update-blog-post": texted(
    { id: 201, names: joined(page, HELD) },
    {
      createdAt: "2026-12-24",
      id: "201",
      status: "current",
      title: "News",
      version: NEXT,
    },
    { others: { ...DRAFT, ...OTHERS_HELD } }
  ),
  "api::update-database-entries": inRows(
    changing(cells, {
      fields: ["Task", "State"],
      options: ["Wet"],
      was: ["Mend", "Open"],
    }),
    changing(others, {
      fields: ["Count", "Done", "Due"],
      was: ["2", "no", ""],
    }),
    changing(opened, {
      fields: ["Task", "State"],
      options: ["Open"],
      was: ["Mend", "Open"],
    })
  ),
  "api::update-footer-comment": texted(
    { "comment-id": 601, names: joined(comment, { formatting: [] }) },
    { version: NEXT }
  ),
  "api::update-inline-comment": texted(
    { "comment-id": 701, names: joined(comment, { formatting: [] }) },
    { resolved: true, version: NEXT }
  ),
  "api::update-page": [
    texted(
      {
        id: 101,
        names: joined(page, HELD),
      },
      { id: "101", status: "current", title: "Attic", version: NEXT },
      { others: { ...DRAFT, ...OTHERS_HELD } }
    ),
    movingOrGiving({ parentId: "102" }, { parent: "Plans" }),
    movingOrGiving({ ownerId: "u-1" }, { people: [ADA] }),
  ],
  "api::update-page-title": {
    call: {
      body: { status: "current", title: "Attic" },
      id: 101,
      names: joined(page, { status: "current" }),
    },
    others: { ...DRAFT, "names.status": "archived" },
  },
  "api::update-task": {
    call: {
      body: { status: "complete" },
      id: 801,
      names: {
        assignee: "Bentley",
        on: "Roof",
        space: SPACE,
        task: "Paint the door",
      },
    },
    others: { "body.status": "incomplete" },
  },
  ...looking("blogpost", 201),
  ...looking("page", 101),
  "api::post-redact-blog": redacted(201),
  "api::post-redact-page": redacted(101),
} satisfies Readonly<Record<string, Example | readonly Example[]>>;

/** The functions written by hand, by their ids without the worker's name. */
export const byHand = {
  "attachments::upload": {
    call: {
      comment: "Listen",
      file: FILE,
      id: "101",
      minor_edit: true,
      names: page,
    },
  },
  "blogposts::create": [
    {
      call: {
        names: { space: SPACE },
        space: "ENG",
        storage: "<p>It drips</p>",
        title: "News",
      },
      others: { storage: "<p>It pours</p>" },
    },
    {
      call: {
        names: { space: SPACE },
        space: "65537",
        text: "It drips",
        title: "News",
      },
    },
  ],
  "blogposts::rename": {
    call: {
      id: "201",
      message: "Wetter",
      names: joined(page, { status: "current" }),
      title: "News",
    },
  },
  "blogposts::update": [
    {
      call: {
        id: "201",
        message: "Wetter",
        names: joined(page, HELD),
        storage: "<p>It drips</p>",
        title: "News",
        version: 4,
      },
      others: { ...OTHERS_HELD, storage: "<p>It pours</p>" },
    },
    {
      call: {
        id: PLAIN_ID,
        names: joined(page, { formatting: [], status: "current" }),
        text: "It drips",
        version: 4,
      },
    },
  ],
  "comments::create": { call: { id: "101", names: page, text: "It drips" } },
  "inline-comments::create": {
    call: {
      id: "101",
      names: page,
      occurrence: 2,
      selection: "drips",
      text: "Where?",
    },
  },
  "inline-comments::resolve": {
    call: { comment_id: "701", names: comment, resolved: true },
  },
  "pages::create": [
    {
      call: {
        names: inTree,
        parent_id: "102",
        space: "ENG",
        storage: "<p>It drips</p>",
        title: "Attic",
      },
      others: { storage: "<p>It pours</p>" },
    },
    {
      call: {
        names: { space: SPACE },
        space: "ENG",
        text: "It drips",
        title: "Attic",
      },
    },
  ],
  "pages::delete": {
    call: { id: "101", names: joined(page, { under: "3" }) },
  },
  "pages::update": [
    {
      call: {
        id: "101",
        message: "Wetter",
        names: joined(page, HELD),
        storage: "<p>It drips</p>",
        title: "Attic",
        version: 4,
      },
      others: { ...OTHERS_HELD, storage: "<p>It pours</p>" },
    },
    {
      call: {
        id: PLAIN_ID,
        names: joined(page, { formatting: [], status: "current" }),
        text: "It drips",
        version: 4,
      },
    },
  ],
} satisfies Readonly<Record<string, Example | readonly Example[]>>;
