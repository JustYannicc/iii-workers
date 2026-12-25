// What follows from a call, where the wrong word would promise the opposite: alarms that may come
// or be held back once a maintenance ends, a rule that takes every alert, a run that is over.
import assert from "node:assert/strict";

import { NotWhatWasApproved } from "atlassian";
import type { Schema } from "effect";
import { test } from "vitest";

import { ASSETS, changesIn, OPS } from "./desk-answers.ts";
import { joined } from "./examples.ts";
import { approved, isRefused, lineOf } from "./lines-of.ts";

const team = { team: "Roofers" };
const TEAM = { teamId: "team-1" };
const DATES = {
  endDate: "2027-01-02T09:00:00Z",
  startDate: "2027-01-01T09:00:00Z",
};

const QUIET = "OFF policy Quiet hours (id pol-1)";
const OFF_PAGER = "OFF integration Pager (id int-1)";
const maintenance = (id: string, now: readonly string[]) => ({
  id,
  names: { maintenance: "New disks", now },
});

test("a maintenance that ends may let alarms come, or a policy hold them back, and promises neither", () => {
  const ends = (...now: readonly string[]) =>
    lineOf("ops::cancel-global-maintenance", maintenance("m-1", now));
  const policy = ends("OFF policy Quiet hours (id pol-1)");
  assert.match(
    policy,
    /which switches OFF policy "Quiet hours" \(id pol-1\): a policy that is ON can change or SILENCE alarms\./u
  );
  assert.doesNotMatch(policy, /alarms may come/u);
  isRefused(ends("Quiet hours"), /names\.now has to say ON or OFF/u);
  assert.match(
    ends("ON policy Quiet hours (id pol-1)"),
    /: what was ON may hold none back\./u
  );
  assert.match(
    ends(
      "OFF integration Pager (id int-1)",
      "OFF policy Quiet hours (id pol-1)"
    ),
    /: alarms may come(?: from what was OFF)?, (?:a policy that is|policies) ON can/u
  );
  const { id, names } = maintenance("m-1", [
    "OFF policy Quiet hours (id pol-1)",
  ]);
  assert.match(
    lineOf("ops::cancel-team-maintenance", {
      ...TEAM,
      id,
      names: joined(names, team),
    }),
    /: a policy that is ON can change, delay or SILENCE alarms\./u
  );
  assert.match(
    lineOf("ops::delete-global-maintenance", { id, names }),
    /none of that happens then, and a policy that stays ON can .* One that runs now can only be ended/u
  );
});

test("a maintenance whose policy is switched the other way meanwhile is not ended", async () => {
  const path = `${OPS}/maintenances/m-1`;
  const there = (state: string) => ({
    [path]: {
      description: "New disks",
      rules: [{ entity: { id: "pol-1", type: "policy" }, state }],
    },
  });
  const input = maintenance("m-1", ["OFF policy Quiet hours (id pol-1)"]);
  const key = "ops::cancel-global-maintenance";
  const same = await approved(key, input, there("disabled"));
  assert.equal(same.result._tag, "Success", JSON.stringify(same.result));
  for (const state of ["enabled", "noMaintenance"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const { result, sent } = await approved(key, input, there(state));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
    );
    assert.equal(result.failure.what, "names.now");
    assert.deepEqual(changesIn(sent), []);
  }
});

const adding = (type: string, state: string) =>
  lineOf("ops::create-global-maintenance", {
    body: { ...DATES, rules: [{ entity: { id: "x-1", type }, state }] },
    names: { whom: ["Pager"] },
  });

test("a new maintenance SILENCES what alarms come through, not what holds them back", () => {
  assert.match(adding("integration", "disabled"), /^SILENCES WHAT IS OFF\. /u);
  assert.match(
    adding("policy", "enabled"),
    /^FOR EVERY TEAM: .*; a policy that is ON can change or SILENCE alarms: ON policy/u
  );
  assert.match(
    adding("policy", "disabled"),
    /^FOR EVERY TEAM: .*; a policy that is OFF holds no alarm back: OFF policy/u
  );
});

const changedRule = (body: Schema.JsonObject, tellsOf?: string) =>
  lineOf("ops::update-notification-rule", {
    body,
    id: "nr-1",
    names: {
      ...(tellsOf !== undefined && { tellsOf }),
      ...(body.criteria !== undefined && { dropped: [] }),
      rule: "Quiet",
    },
  });

const newRule = (body: Schema.JsonObject) =>
  lineOf("ops::create-notification-rule", {
    body: joined({ enabled: true, name: "Quiet", order: 0 }, body),
  });

test("the person's own rule without criteria is for EVERY alert, and says so", () => {
  assert.match(
    newRule({ actionType: "create-alert" }),
    /own alarm rule "Quiet", for EVERY alert\. The first/u
  );
  assert.doesNotMatch(
    newRule({ actionType: "schedule-start" }),
    /EVERY alert/u
  );
  // A changed one keeps the conditions it has, by Atlassian's own words.
  const onAlerts = { actionType: "create-alert", enabled: true, name: "Quiet" };
  assert.doesNotMatch(
    changedRule(onAlerts, "closed-alert"),
    /EVERY alert|refused/u
  );
  // One that told of schedules has none to keep.
  assert.match(
    changedRule(onAlerts, "schedule-start"),
    /"Quiet" \(id nr-1\), until now on "schedule-start": maybe for EVERY alert now\. /u
  );
  isRefused(changedRule(onAlerts), /names\.tellsOf needs one name/u);
  assert.match(
    changedRule({
      actionType: "create-alert",
      criteria: { type: "match-all" },
      enabled: true,
      name: "Quiet",
    }),
    /for EVERY alert/u
  );
});

const stopping = (now: string) => ({
  importExecutionId: "run-1",
  importSourceId: "imp-1",
  names: { now, source: "Laptops" },
  workspaceId: "ws-1",
});

test("a run of an import is stopped only while it has not ended", async () => {
  isRefused(lineOf("assets::cancel-import", stopping("ended")), /has ended/u);
  const path = `${ASSETS}/importsource/imp-1/executions/run-1/status`;
  const { result, sent } = await approved(
    "assets::cancel-import",
    stopping("not ended"),
    { [path]: { status: "DONE" } }
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.deepEqual(changesIn(sent), []);
});

const renaming = (name: string) =>
  lineOf("assets::schema-update", {
    body: { description: "What we have", name },
    id: "3",
    names: { schema: "Assets" },
    workspaceId: "ws-1",
  });

test("a new name in Assets says what may stop, the same name does not", () => {
  const stops = /Searches and rules by the old name may stop working/u;
  assert.match(renaming("Hardware"), stops);
  assert.match(
    renaming("Hardware"),
    /\. Shown by it too where the old name was shown\. Searches/u
  );
  assert.doesNotMatch(renaming("Assets"), stops);
});

const changing = (now: readonly string[], rules: Schema.Json) => ({
  body: { description: "Moved", rules },
  id: "m-1",
  names: { maintenance: "New disks", now, whom: ["Pager"] },
});
const PAGER = [
  { entity: { id: "int-1", type: "integration" }, state: "disabled" },
];

test("a maintenance's new list says what the old one held and what follows from dropping it", () => {
  const key = "ops::update-global-maintenance";
  const { names, ...site } = changing([QUIET], PAGER);
  const whole = lineOf(key, { ...site, names });
  assert.match(
    whole,
    /instead of OFF policy "Quiet hours" \(id pol-1\), so a policy that is ON can change or SILENCE alarms: because "Moved", OFF integration "Pager"/u
  );
  // A team's line has less room, and says the same in fewer words.
  assert.match(
    lineOf("ops::update-team-maintenance", {
      ...site,
      ...TEAM,
      names: joined(names, team),
    }),
    /instead of OFF policy "Quiet hours", so policies ON can SILENCE: because "Moved", OFF integration "Pager"/u
  );
  // What stays as it is follows from nothing; what goes, or is switched the other way, does.
  assert.match(
    lineOf(key, changing([OFF_PAGER], PAGER)),
    /instead of OFF integration "Pager" \(id int-1\): /u
  );
  assert.match(
    lineOf(key, changing(["OFF sync Tickets (id syn-1)"], PAGER)),
    /, so alarms may come from what was OFF: /u
  );
  assert.match(
    lineOf(key, changing(["ON integration Pager (id int-1)"], PAGER)),
    /, so what was ON may bring no alarms: /u
  );
  // Another of the same name is another.
  assert.match(
    lineOf(key, changing(["OFF integration Pager (id int-2)"], PAGER)),
    /, so alarms may come from what was OFF: /u
  );
  isRefused(
    lineOf(key, {
      ...changing([QUIET], []),
      names: { maintenance: "New disks", now: [QUIET] },
    }),
    /body\.rules has to hold what it switches from now on/u
  );
});

test("a maintenance that holds a policy OFF is deleted with ordinary names, its ids short", () => {
  const line = lineOf("ops::delete-global-maintenance", {
    id: "4f5b7ef6-95cb-4b2c-8f0f-0e2a7faf8fca",
    names: {
      maintenance: "New disks",
      now: [
        "OFF policy Suppress everything at night (id …1b9c21)",
        "OFF integration Pager (id …5d7e02)",
      ],
    },
  });
  assert.match(
    line,
    /OFF policy "Suppress everything at night".*, OFF integration "Pager".*: none of that happens then, and policies that stay ON can SILENCE\./u
  );
});

test("what Atlassian has no name for keeps its id, however full the line", () => {
  const line = lineOf("ops::delete-global-maintenance", {
    id: "4f5b7ef6-95cb-4b2c-8f0f-0e2a7faf8fca",
    names: {
      maintenance: "New disks",
      now: [
        "OFF policy Suppress at night (id …1b9c21)",
        "OFF policy (name unknown) (id …5d7e02)",
      ],
    },
  });
  assert.match(
    line,
    /OFF policy "Suppress at night", OFF policy "\(name unknown\)" \(id …5d7e02\):/u
  );
});

test("a name the line shows without quotes takes only its own words or a number", () => {
  const words = "0, and nothing changes";
  isRefused(
    lineOf("assets::cancel-import", stopping("not ended. It is a dry run")),
    /names\.now has to be: not ended/u
  );
  const policy = { body: { order: 1 }, policyId: "pol-1" };
  const names = { place: words, policy: "Quiet hours" };
  for (const line of [
    lineOf("ops::policies-create-global-policy", { ...policy, names }),
    lineOf("ops::team-policies-create-global-policy", {
      ...policy,
      ...TEAM,
      names: joined(names, team),
    }),
    lineOf("ops::change-routing-rule-order", {
      ...TEAM,
      body: { order: 1 },
      id: "rr-1",
      names: joined(team, { place: words, rule: "At night" }),
    }),
  ]) {
    isRefused(line, /names\.place has to be a number/u);
  }
  const counts = { object: "ITSM-88 Laptop", objects: "3", requests: "2" };
  for (const key of ["objects", "requests"]) {
    isRefused(
      lineOf("assets::object-delete", {
        id: "88",
        names: joined(counts, { [key]: words, type: "Laptop" }),
        workspaceId: "ws-1",
      }),
      new RegExp(`names\\.${key} has to be a number`, "u")
    );
  }
});

test("a cancelled run of an import counts as ended", async () => {
  const path = `${ASSETS}/importsource/imp-1/executions/run-1/status`;
  const { result, sent } = await approved(
    "assets::cancel-import",
    stopping("not ended"),
    { [path]: { status: "CANCELLED" } }
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
  );
  assert.deepEqual(changesIn(sent), []);
});
