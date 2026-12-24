// What follows from a call, where the wrong word would promise the opposite: alarms that come again
// or are held back once a maintenance ends, a rule that takes every alert, a run that is over.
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

const maintenance = (id: string, now: readonly string[]) => ({
  id,
  names: { maintenance: "New disks", now },
});

test("a maintenance that ends brings back alarms, or a policy that holds them back, and says which", () => {
  const ends = (...now: readonly string[]) =>
    lineOf("ops::cancel-global-maintenance", maintenance("m-1", now));
  const policy = ends("OFF policy Quiet hours");
  assert.match(
    policy,
    /which switches OFF policy "Quiet hours": a policy that is ON can change, delay or SILENCE alarms\./u
  );
  assert.doesNotMatch(policy, /come again/u);
  isRefused(ends("Quiet hours"), /names\.now has to say ON or OFF/u);
  assert.match(
    ends("ON policy Quiet hours"),
    /: a policy that is OFF holds no alarm back\./u
  );
  assert.match(
    ends("OFF integration Pager", "OFF policy Quiet hours"),
    /: the alarms of what was off come again, a policy that is ON can/u
  );
  const { id, names } = maintenance("m-1", ["OFF policy Quiet hours"]);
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
  const input = maintenance("m-1", ["OFF policy Quiet hours"]);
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
    /^FOR EVERY TEAM: .*; a policy that is ON can change, delay or SILENCE alarms: ON policy/u
  );
  assert.match(
    adding("policy", "disabled"),
    /^FOR EVERY TEAM: .*; a policy that is OFF holds no alarm back: OFF policy/u
  );
});

const changedRule = (body: Schema.JsonObject) =>
  lineOf("ops::update-notification-rule", {
    body,
    id: "nr-1",
    names: { rule: "Quiet" },
  });

const newRule = (body: Schema.JsonObject) =>
  lineOf("ops::create-notification-rule", {
    body: joined({ enabled: true, name: "Quiet", order: 0 }, body),
  });

test("the person's own rule without criteria is for EVERY alert, and says so", () => {
  assert.match(
    newRule({ actionType: "create-alert" }),
    /own alarm rule "Quiet", for EVERY alert\. Only the first/u
  );
  assert.doesNotMatch(
    newRule({ actionType: "schedule-start" }),
    /EVERY alert/u
  );
  isRefused(
    changedRule({ actionType: "create-alert", enabled: true, name: "Quiet" }),
    /body\.criteria has to be given/u
  );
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
  assert.doesNotMatch(renaming("Assets"), stops);
});
