// The setting that says at which GitLabs a pipeline can read no variables of the whole instance:
// off for every GitLab it does not name, and when it is broken, also while the worker runs.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { describe, test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { branch, gitlab } from "./fixtures.ts";
import {
  SITE,
  answering,
  approveMr,
  at,
  cancelJob,
  cancelPipeline,
  closeIssue,
  commentIssue,
  commentMr,
  commitFiles,
  createBranch,
  createIssue,
  createMr,
  editIssue,
  editMr,
  replyMr,
  retryJob,
  retryPipeline,
} from "./own-world.ts";

describe.each([
  { fields: {}, one: createBranch, what: createBranch.id },
  { fields: {}, one: commitFiles, what: commitFiles.id },
  { fields: {}, one: createMr, what: createMr.id },
  { fields: { title: "Fix it" }, one: editMr, what: "a new title" },
  { fields: { target_branch: "next" }, one: editMr, what: "a new target" },
  { fields: { state: "reopen" }, one: editMr, what: "a reopened one" },
  { fields: {}, one: retryJob, what: retryJob.id },
  { fields: {}, one: retryPipeline, what: retryPipeline.id },
  { fields: {}, one: cancelJob, what: cancelJob.id },
  { fields: {}, one: cancelPipeline, what: cancelPipeline.id },
])("$what can start a pipeline or let one go on", ({ fields, one }) => {
  const withSetting = async (checked: readonly string[]) =>
    await one.run({}, fields, "none", checked);

  test("so it asks until the setting names this GitLab, and says so", async () => {
    const lists = [
      [],
      ["gitlab.com"],
      [`https://${SITE}`],
      [SITE.toUpperCase()],
      [`${SITE}/`],
      ["example.com"],
    ];
    await Promise.all(
      lists.map(async (checked) => {
        const { refused, writes } = await withSetting(checked);
        assert.deepEqual([refused?.status, writes], [403, []], one.id);
        const reason = refused?.reason ?? "";
        assert.match(reason, /setting gitlabsWithoutInstanceVariables/u);
        assert.ok(reason.includes(`use ${one.id}-any with the same input`));
        assert.ok(!reason.includes(SITE));
      })
    );
  });

  test("and runs once it does, beside others", async () => {
    const { refused, writes } = await withSetting(["gitlab.com", SITE]);
    assert.deepEqual([refused, writes], [null, [one.write]]);
  });
});

test("what starts no pipeline does not need the setting", async () => {
  const free = [
    createIssue,
    editIssue,
    closeIssue,
    commentIssue,
    editMr,
    approveMr,
    commentMr,
    replyMr,
  ];
  await Promise.all(
    free.map(async (one) => {
      const { refused } = await one.run({}, {}, "none", []);
      assert.equal(refused, null, one.id);
    })
  );
});

test("each setting falls back alone: broken, it is what it was by default", () => {
  const read = Schema.decodeUnknownSync(Schema.toCodecJson(settings.schema));
  const broken = [true, SITE, { [SITE]: true }, null, [SITE, 1], [[SITE]]];
  for (const value of broken) {
    const stored = { gitlabsWithoutInstanceVariables: value, perPage: 5 };
    const { gitlabsWithoutInstanceVariables, perPage } = read(stored);
    assert.deepEqual([gitlabsWithoutInstanceVariables, perPage], [[], 5]);
  }
  assert.deepEqual(
    read({
      gitlabsWithoutInstanceVariables: [SITE],
      logLines: "x",
      perPage: 0,
    }),
    { ...read({}), gitlabsWithoutInstanceVariables: [SITE] }
  );
  // An empty list is every account, so a broken one is not taken for it: nobody's is watched.
  const broadly = read({}).eventAccounts;
  assert.deepEqual(broadly, []);
  for (const stored of [
    { eventAccounts: "work" },
    { eventAccounts: ["work", 5] },
    { eventAccounts: [""] },
    "no settings",
  ]) {
    const { eventAccounts, ...others } = read(stored);
    assert.deepEqual(eventAccounts, ["no account"]);
    assert.deepEqual({ ...others, eventAccounts: [] }, read({}));
  }
  const { gitlabsWithoutInstanceVariables: byDefault } = read({});
  assert.deepEqual(byDefault, []);
  const { gitlabsWithoutInstanceVariables: named } = read({
    gitlabsWithoutInstanceVariables: [SITE],
  });
  assert.deepEqual(named, [SITE]);
});

test("the form says when an address has to be taken out again", () => {
  const form = JSON.stringify(Schema.toJsonSchemaDocument(settings.schema));
  assert.match(form, /take it out as soon as it gets any/u);
});

const isRow = Schema.is(Schema.Record(Schema.String, Schema.Unknown));
test("the setting is held against the GitLab of the account the call names", async () => {
  const asked: unknown[] = [];
  const withAccount = async (account: string | undefined, checked: string) => {
    const { run } = gitlab(answering({}, branch), {
      gitlabsWithoutInstanceVariables: [checked],
      intercept: ({ functionId, payload }, proceed) => {
        if (functionId !== "connect::accounts::get") {
          return proceed;
        }
        asked.push(payload);
        const isHome = JSON.stringify(payload).includes('"home"');
        return proceed.pipe(
          Effect.map((row) =>
            isHome && isRow(row) ? { ...row, site: "gitlab.com" } : row
          )
        );
      },
    });
    const input = { ...at, name: "fix/thing", ref: "main" };
    const named = account === undefined ? input : { ...input, account };
    const result = await run(call(contracts.createBranch, named));
    return result._tag;
  };
  assert.equal(await withAccount(undefined, SITE), "Success");
  assert.equal(await withAccount("home", SITE), "Failure");
  assert.equal(await withAccount("home", "gitlab.com"), "Success");
  assert.equal(asked.length, 3);
});

/** The settings as iii keeps them, read again when the worker is told that they changed. */
test("a GitLab taken out counts no more at once, whatever else is broken beside it", async () => {
  let stored: Schema.Json = { gitlabsWithoutInstanceVariables: [SITE] };
  const events: string[] = [];
  const { run } = gitlab(answering({}, branch), {
    onEvent: (event) => {
      events.push(JSON.stringify(event));
    },
    intercept: ({ functionId }, proceed) => {
      if (functionId === "configuration::ensure") {
        return Effect.succeed({ action: "preserved" });
      }
      return functionId === "configuration::get"
        ? Effect.sync(() => ({ id: "test-worker", value: stored }))
        : proceed;
    },
    stored: true,
  });
  const changed = defineFunction({
    description: "The worker reads its settings again.",
    id: "test-worker::on-config-change",
    input: Schema.Struct({}),
    output: Schema.Unknown,
    readOnly: true,
  });
  const ask = call(contracts.createBranch, {
    ...at,
    name: "fix/thing",
    ref: "main",
  });
  const good = { gitlabsWithoutInstanceVariables: [SITE] };
  const values: readonly (readonly [Schema.Json, string])[] = [
    [good, "Success"],
    [{ gitlabsWithoutInstanceVariables: [], perPage: "x" }, "Failure"],
    [good, "Success"],
    [{ gitlabsWithoutInstanceVariables: SITE, logLines: -1 }, "Failure"],
    [{ ...good, eventAccounts: "work" }, "Success"],
    [good, "Success"],
    ["no settings", "Failure"],
  ];
  const result = await run(
    Effect.all(
      values.map(([value]) =>
        Effect.gen(function* reload() {
          stored = value;
          yield* call(changed, {});
          return (yield* Effect.result(ask))._tag;
        })
      )
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    result.success,
    values.map(([, expected]) => expected)
  );
  // The log names what is broken, never what it held.
  const said = events.join("\n");
  for (const name of [
    "perPage",
    "gitlabsWithoutInstanceVariables",
    "logLines",
  ]) {
    assert.ok(
      said.includes(`The setting ${name} cannot be read, so its default counts`)
    );
  }
  assert.ok(
    said.includes(
      "Every setting cannot be read, so the defaults count, and no account is watched for these events"
    )
  );
  assert.ok(
    said.includes(
      "The setting eventAccounts cannot be read, so no account is watched for these events"
    )
  );
  assert.ok(!said.includes("no settings"));
  assert.ok(!said.includes(SITE));
});
