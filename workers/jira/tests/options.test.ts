// The choices of a custom field and project templates, which several projects share: the line says
// every choice old and new and which projects it is for, or the call does not go out.
import assert from "node:assert/strict";

import type { Given } from "atlassian";
import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import { joined } from "./examples.ts";
import { make, THERE } from "./jira-answers.ts";

const API = "/rest/api/3";
const CONTEXTS = `${API}/field/customfield_10023/context`;
const COVERED = `${CONTEXTS}/projectmapping`;
const OPTIONS = `${CONTEXTS}/700/option`;
const TEMPLATE = `${API}/project-template/live-template`;
type There = Readonly<Record<string, Schema.Json>>;

const lineOf = (key: string, given: Given) =>
  functions.lineOf(`jira::${key}`, given) ?? assert.fail(key);
const isRefused = (line: string, why: RegExp) => {
  assert.match(line, /^This will be refused: /u);
  assert.match(line, why);
};
const run = async (
  key: string,
  tries: readonly { readonly input: Given; readonly there?: There }[]
) => {
  const contract =
    functions.contracts.find(({ id }) => id === `jira::${key}`) ??
    assert.fail(key);
  const made = await make(
    tries.map(({ input, there = {} }) => ({
      allowed: true,
      contract,
      input,
      there: { ...THERE, ...there },
    }))
  );
  return made.map(({ bodies, result, sent }) => ({
    bodies,
    changes: sent.filter((one) => !one.startsWith("GET ")),
    result,
    sent,
  }));
};
/** Why a call was stopped before anything was changed. */
const stopped = ({
  changes,
  result,
}: Awaited<ReturnType<typeof run>>[number]) => {
  assert.deepEqual(changes, []);
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  return result.failure;
};

const UPDATE = "api::update-custom-field-option";
const MOVE = "api::reorder-custom-field-options";
const ADD = "api::create-custom-field-option";
const place = { contextId: 700, fieldId: "customfield_10023" };
const renaming = (projects: readonly string[]) => ({
  ...place,
  body: { options: [{ id: "501", value: "Crimson" }] },
  names: { field: "Colour", options: ["Red"], projects },
});
const BOTH = ["Website (WEB)", "App (APP)"];

test("a choice's new name says that every issue shows it, and where", () => {
  assert.equal(
    lineOf(UPDATE, renaming(BOTH)),
    'Change choices of the field "Colour" (id 10023) in projects "Website" (WEB), "App" (APP). EVERY issue shows the new name; filters, boards, rules by the old may break: "Red" (id 501) to "Crimson". As default account'
  );
  assert.match(
    lineOf(UPDATE, renaming(["ALL PROJECTS"])),
    / in ALL PROJECTS without choices of their own\. EVERY issue/u
  );
  assert.match(lineOf(UPDATE, renaming([])), / in projects NONE\./u);
});

test("a global context is ALL PROJECTS, and nobody gets past it by naming one", async () => {
  const there = {
    [CONTEXTS]: {
      isLast: true,
      values: [{ id: "700", isGlobalContext: true }],
    },
  };
  const [all, one, missing] = await run(UPDATE, [
    { input: renaming(["ALL PROJECTS"]), there },
    { input: renaming(BOTH), there },
    { input: renaming(["Website (WEB)"]) },
  ]);
  assert.ok(all?.result._tag === "Success", JSON.stringify(all));
  assert.deepEqual(all.result.success, {
    answer: {},
    before: { options: [{ disabled: false, id: "501", value: "Red" }] },
  });
  assert.deepEqual(all.bodies, [
    { options: [{ id: "501", value: "Crimson" }] },
  ]);
  for (const each of [one, missing]) {
    assert.ok(each);
    const failure = stopped(each);
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.equal(failure.what, "names.projects");
    assert.equal(failure.reason, "reads_otherwise");
  }
});

test("projects on a second page are read too, and a list that stops early is not all of them", async () => {
  const first = {
    isLast: false,
    values: [{ contextId: "700", projectId: "10000" }],
  };
  const second = {
    isLast: true,
    values: [{ contextId: "700", projectId: "10001" }],
  };
  const [whole, short, cutOff, many] = await run(UPDATE, [
    {
      input: renaming(BOTH),
      there: {
        [`${COVERED}?startAt=0`]: first,
        [`${COVERED}?startAt=1`]: second,
      },
    },
    {
      input: renaming(["Website (WEB)"]),
      there: {
        [`${COVERED}?startAt=0`]: first,
        [`${COVERED}?startAt=1`]: second,
      },
    },
    {
      input: renaming(["Website (WEB)"]),
      there: {
        [`${COVERED}?startAt=0`]: first,
        [`${COVERED}?startAt=1`]: { isLast: false, values: [] },
      },
    },
    {
      input: renaming(["Website (WEB)"]),
      there: {
        [COVERED]: {
          isLast: true,
          values: Array.from({ length: 31 }, () => first.values).flat(),
        },
      },
    },
  ]);
  assert.ok(whole && short && cutOff && many);
  assert.equal(whole.result._tag, "Success", JSON.stringify(whole.result));
  for (const [each, reason] of [
    [short, "reads_otherwise"],
    [cutOff, "unreadable"],
    // Not that Jira did not say: it said more than a line can name.
    [many, "reads_otherwise"],
  ] as const) {
    const failure = stopped(each);
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.deepEqual(
      { reason: failure.reason, what: failure.what },
      { reason, what: "names.projects" }
    );
  }
});

test("a choice that is not in the context, or not said whole, is not changed", async () => {
  const [gone, half] = await run(UPDATE, [
    {
      input: renaming(BOTH),
      there: { [OPTIONS]: { isLast: true, values: [] } },
    },
    {
      input: renaming(BOTH),
      there: {
        [OPTIONS]: { isLast: true, values: [{ id: "501", value: "Red" }] },
      },
    },
  ]);
  assert.ok(gone && half);
  const failure = stopped(gone);
  assert.ok(failure instanceof NotWhatWasApproved);
  assert.equal(failure.what, "names.options");
  stopped(half);
});

const shown = (
  key: string,
  body: Schema.JsonObject,
  names: readonly string[]
) =>
  lineOf(key, {
    ...place,
    body,
    names: {
      field: "Colour",
      options: names,
      projects: BOTH,
      ...(key === MOVE && { parent: "" }),
    },
  });

test("every choice shows with what happens to it; one that says nothing or too much is refused", () => {
  assert.match(
    shown(
      UPDATE,
      {
        options: [
          { disabled: false, id: "501" },
          { disabled: true, id: "502", value: "Lime" },
        ],
      },
      ["Red", "Green"]
    ),
    /"Red" \(id 501\) switched on; "Green" \(id 502\) to "Lime", SWITCHED OFF/u
  );
  assert.match(
    shown(
      ADD,
      {
        options: [
          { value: "Blue" },
          { optionId: "501", value: "Dark" },
          { optionId: "502", value: "Pale" },
        ],
      },
      ["Red", "Green"]
    ),
    /"Blue"; "Dark" under "Red" \(id 501\); "Pale" under "Green" \(id 502\)/u
  );
  const UNSAID = /body\.options holds something no line can show/u;
  for (const option of [
    { id: "501" },
    { id: "501", value: "" },
    { id: "501", note: "unseen", value: "Crimson" },
    { disabled: null, id: "501", value: "Crimson" },
  ]) {
    isRefused(
      shown(UPDATE, { options: [option] }, ["Red"]),
      /holds|does not fit/u
    );
  }
  isRefused(shown(ADD, { options: [{ value: "" }] }, []), UNSAID);
  isRefused(shown(ADD, { options: [] }, []), /has to hold a choice/u);
});

const page = (isLast: boolean, ...ids: readonly string[]) => ({
  isLast,
  values: ids.map((id) => ({
    disabled: false,
    id,
    value: id === "501" ? "Red" : "B",
  })),
});

test("choices are moved to one place, and the order before comes back whole", async () => {
  const order = (body: Schema.JsonObject, names: readonly string[]) =>
    shown(MOVE, joined({ customFieldOptionIds: ["501"] }, body), names);
  assert.match(
    order({ after: "502" }, ["Red", "Green"]),
    /^Move the choices "Red" \(id 501\) right after "Green" \(id 502\) in the field/u
  );
  assert.match(
    order({ position: "Last" }, ["Red"]),
    /\(id 501\) to be last in/u
  );
  isRefused(order({}, ["Red"]), /one of the two/u);
  isRefused(
    order({ after: "502", position: "First" }, ["Red", "Green"]),
    /one of the two/u
  );
  const input = {
    ...place,
    body: { customFieldOptionIds: ["501"], position: "Last" },
    names: { field: "Colour", options: ["Red"], parent: "", projects: BOTH },
  };
  const [moved, cutOff] = await run(MOVE, [
    {
      input,
      there: {
        [`${OPTIONS}?startAt=0`]: page(false, "501", "502"),
        [`${OPTIONS}?startAt=2`]: page(true, "503"),
      },
    },
    {
      input,
      there: {
        [`${OPTIONS}?startAt=0`]: page(false, "501"),
        [`${OPTIONS}?startAt=1`]: page(false),
      },
    },
  ]);
  assert.ok(moved?.result._tag === "Success", JSON.stringify(moved));
  assert.match(
    JSON.stringify(moved.result.success),
    /"before":\{"customFieldOptionIds":\["501","502","503"\],"position":"First"\}/u
  );
  assert.ok(cutOff);
  stopped(cutOff);
});

const ROOFS = { liveTemplateProjectIdReference: 10_000, name: "Roofs" };
const KEY = { projectTemplateKey: { key: "t-1" } };

test("a template is deleted only when Jira says what it is called and what it is made from", async () => {
  const input = {
    names: { project: "Website", template: "Roofs" },
    templateKey: "t-1",
  };
  const [deleted, nameless, unmade, other, unsaid] = await run(
    "api::remove-template",
    [
      { input },
      {
        input,
        there: {
          [TEMPLATE]: { ...KEY, liveTemplateProjectIdReference: 10_000 },
        },
      },
      { input, there: { [TEMPLATE]: { ...KEY, name: "Roofs" } } },
      // Jira answers another template than the one asked for, or does not say which.
      {
        input,
        there: { [TEMPLATE]: { ...ROOFS, projectTemplateKey: { key: "t-2" } } },
      },
      { input, there: { [TEMPLATE]: ROOFS } },
    ]
  );
  assert.equal(deleted?.result._tag, "Success");
  assert.deepEqual(deleted?.changes, [
    `DELETE ${API}/project-template/remove-template`,
  ]);
  for (const [each, what, reason] of [
    [nameless, "names.template", "unreadable"],
    [unmade, "names.project", "reads_otherwise"],
    [other, "names.project", "unreadable"],
    [unsaid, "names.project", "unreadable"],
  ] as const) {
    assert.ok(each);
    const failure = stopped(each);
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.deepEqual(
      { reason: failure.reason, what: failure.what },
      { reason, what }
    );
  }
  // A snapshot may name no project: it can be deleted once the person read that.
  const alone = { ...input, names: { project: "", template: "Roofs" } };
  assert.match(
    lineOf("api::remove-template", alone),
    /made from a project Jira does not name, for everyone/u
  );
  const [snapshot] = await run("api::remove-template", [
    { input: alone, there: { [TEMPLATE]: { ...KEY, name: "Roofs" } } },
  ]);
  assert.equal(snapshot?.result._tag, "Success", JSON.stringify(snapshot));
});

/** Two countries, each with an "Other", as Jira lists them: the first step, then the second. */
const COUNTRIES = {
  isLast: true,
  values: [
    { disabled: false, id: "500", value: "Germany" },
    { disabled: false, id: "600", value: "France" },
    { disabled: false, id: "503", optionId: "500", value: "Other" },
    { disabled: false, id: "603", optionId: "600", value: "Other" },
    { disabled: false, id: "504", optionId: "500", value: "Berlin" },
  ],
};
const inCountries = (body: Schema.JsonObject, names: Schema.JsonObject) => ({
  input: {
    ...place,
    body,
    names: joined({ field: "Colour", projects: BOTH }, names),
  },
  there: { [OPTIONS]: COUNTRIES },
});

test("a choice under another shows with it, and is held to it", async () => {
  const body = { options: [{ id: "503", value: "Elsewhere" }] };
  const right = inCountries(body, { options: ["Germany > Other"] });
  assert.match(
    lineOf(UPDATE, right.input),
    /"Germany > Other" \(id 503\) to "Elsewhere"/u
  );
  const [renamed, wrong, alone] = await run(UPDATE, [
    right,
    inCountries(body, { options: ["France > Other"] }),
    inCountries(body, { options: ["Other"] }),
  ]);
  assert.equal(renamed?.result._tag, "Success", JSON.stringify(renamed));
  for (const each of [wrong, alone]) {
    assert.ok(each);
    const failure = stopped(each);
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.equal(failure.what, "names.options");
  }
});

test("a choice that is switched off names those under it", async () => {
  const body = { options: [{ disabled: true, id: "500" }] };
  const names = { options: ["Germany"] };
  const below = ["Germany > Other", "Germany > Berlin"];
  const said = inCountries(body, joined(names, { below }));
  assert.match(
    lineOf(UPDATE, said.input),
    /does not say what becomes of those below: "Germany > Other", "Germany > Berlin": "Germany" \(id 500\) SWITCHED OFF/u
  );
  const [done, silent, on] = await run(UPDATE, [
    said,
    inCountries(body, names),
    inCountries({ options: [{ disabled: false, id: "500" }] }, names),
  ]);
  assert.equal(done?.result._tag, "Success", JSON.stringify(done));
  assert.ok(silent);
  const failure = stopped(silent);
  assert.ok(failure instanceof NotWhatWasApproved);
  assert.equal(failure.what, "names.below");
  assert.equal(on?.result._tag, "Success", JSON.stringify(on));
});

test("choices move among those under the same one, and come back in one call", async () => {
  const body = { customFieldOptionIds: ["504"], position: "First" };
  const names = { options: ["Germany > Berlin"], parent: "Germany" };
  const right = inCountries(body, names);
  assert.match(lineOf(MOVE, right.input), /to be first under "Germany" in/u);
  const [moved, top, mixed] = await run(MOVE, [
    right,
    inCountries(body, joined(names, { parent: "" })),
    inCountries(joined(body, { customFieldOptionIds: ["504", "600"] }), {
      options: ["Germany > Berlin", "France"],
      parent: "Germany",
    }),
  ]);
  assert.ok(moved?.result._tag === "Success", JSON.stringify(moved));
  assert.match(
    JSON.stringify(moved.result.success),
    /"before":\{"customFieldOptionIds":\["503","504"\],"position":"First"\}/u
  );
  for (const each of [top, mixed]) {
    assert.ok(each);
    const failure = stopped(each);
    assert.ok(failure instanceof NotWhatWasApproved);
    assert.equal(failure.what, "names.parent");
  }
});

test("a team-managed field is for its one project, and more than thirty are refused with the reason", async () => {
  const there = {
    [CONTEXTS]: {
      isLast: true,
      values: [{ id: "700", isGlobalContext: true }],
    },
    [`${API}/field`]: [
      {
        id: "customfield_10023",
        name: "Colour",
        scope: { project: { id: "10000" }, type: "PROJECT" },
      },
    ],
  };
  const [own, all] = await run(UPDATE, [
    { input: renaming(["Website (WEB)"]), there },
    { input: renaming(["ALL PROJECTS"]), there },
  ]);
  assert.equal(own?.result._tag, "Success", JSON.stringify(own));
  assert.ok(all);
  assert.ok(stopped(all) instanceof NotWhatWasApproved);
  isRefused(
    lineOf(UPDATE, renaming(Array.from({ length: 31 }, (_, at) => `P${at}`))),
    /more than 30 projects, and no line can name them all/u
  );
});

const saving = (templateGenerationOptions: Schema.JsonObject) =>
  lineOf("api::save-template", {
    body: {
      templateFromProjectRequest: {
        projectId: 10_000,
        templateGenerationOptions,
        templateType: "LIVE",
      },
      templateName: "Roofs",
    },
    names: { project: "Website" },
  });

test("a template says who can use it and what goes on being shared, or is not saved", () => {
  const screens = { enableScreenDelegatedAdminSupport: true };
  isRefused(saving({}), /whether the screens are copied/u);
  isRefused(saving(screens), /whether the workflows are copied/u);
  assert.equal(
    saving(joined(screens, { enableWorkflowDelegatedAdminSupport: false })),
    'Save project "Website" (id 10000) as template "Roofs", for whom Jira admins let. Later changes to what it shares reach all made from it: LIVE, unexplained by Atlassian, copies screens, SHARES workflows. As default account'
  );
});

test("ordinary names fit: a template of a long-named project, and a choice of three projects", () => {
  const saved = lineOf("api::save-template", {
    body: {
      templateDescription: "What every plan of ours begins with",
      templateFromProjectRequest: {
        projectId: 10_000,
        templateGenerationOptions: {
          enableScreenDelegatedAdminSupport: true,
          enableWorkflowDelegatedAdminSupport: false,
        },
        templateType: "SNAPSHOT",
      },
      templateName: "Marketing planning 2027",
    },
    names: { project: "Marketing Team Planning" },
  });
  assert.match(
    saved,
    /^Save project "Marke[^"]*…" \(id 10000\) as template "/u
  );
  const [renamed] = [
    lineOf(UPDATE, {
      ...renaming([
        "Marketing Team Planning (MTP)",
        "Customer Support Europe (CSE)",
        "Website Relaunch 2027 (WEB)",
      ]),
      names: {
        field: "Business unit",
        options: ["Germany > Other"],
        projects: [
          "Marketing Team Planning (MTP)",
          "Customer Support Europe (CSE)",
          "Website Relaunch 2027 (WEB)",
        ],
      },
    }),
  ];
  assert.match(
    renamed ?? "",
    /\(MTP\), "[^"]*" \(CSE\), "[^"]*" \(WEB\)\. EVERY/u
  );
  const deleting = lineOf("api::remove-template", {
    names: {
      project: "Marketing Team Planning",
      template: "Marketing planning 2027",
    },
    templateKey: "com.example.jira.templates:marketing-planning-2027-4f5b7ef6",
  });
  assert.match(
    deleting,
    /\(key "…5b7ef6"\), made from the project "Marketing Team Planning"/u
  );
});
