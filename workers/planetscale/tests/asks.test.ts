// Making a branch can cost money and deleting one takes it from everyone who uses it, so both run
// only on the person's approval of exactly that call.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Schema } from "effect";
import { call, serve } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn, unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  createBranch,
  deleteBranch,
  describeCreateBranch,
  describeDeleteBranch,
  NotAsApproved,
} from "../src/contracts.ts";
import {
  createBranchLive,
  deleteBranchLive,
  describeCreateBranchLive,
  describeDeleteBranchLive,
} from "../src/inventory.ts";

const gate = new GateStandIn();
const functions = serve(
  createBranchLive,
  describeCreateBranchLive,
  deleteBranchLive,
  describeDeleteBranchLive,
  gate.consume
);
const BRANCHES = "/v1/organizations/acme/databases/app-db/branches";

const answer = ({ method }: Sent) =>
  method === "DELETE"
    ? { body: "", status: 204 }
    : {
        body: {
          cluster_name: "PS-10",
          created_at: "2026-11-01T10:00:00Z",
          deletion_protected: false,
          has_replicas: false,
          html_url: "https://app.planetscale.com/acme/app-db/fix-index",
          id: "b2",
          kind: "postgresql",
          name: "fix-index",
          parent_branch: "main",
          production: false,
          ready: true,
          region: { display_name: "AWS eu-central-1", slug: "eu-central" },
          safe_migrations: false,
          schema_last_updated_at: null,
          sharded: false,
          state: "ready",
          updated_at: "2026-11-01T10:00:00Z",
        },
        status: 200,
      };

/** A call an agent makes, which the person approved unless said otherwise. */
const asked = async <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  allowed = true
) => {
  const { run, sent } = withConnect(functions, answer, {
    caller: { worker: "harness" },
  });
  if (allowed) {
    gate.allow(spec, input, "s_1");
  }
  const result = await run(
    call(spec, input, { metadata: { __harness_session: "s_1" } })
  );
  return { result, sent };
};

const lineOf = async <I>(
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I
) => {
  const { run } = withConnect(functions, answer);
  const result = await run(call(describe, { arguments: input }));
  assert.ok(result._tag === "Success");
  assert.ok(result.success.summary.length <= 256, result.success.summary);
  return result.success.summary;
};

interface Shown<I> {
  readonly crowd?: Partial<I>;
  readonly held?: Readonly<Record<string, string>>;
  readonly plain: I;
  readonly samples: readonly Partial<I>[];
}

/** Every field is in the line, each change of one on its own changes it, and `crowd` hides none. */
const showsEach = async <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: Parameters<typeof lineOf<I>>[0],
  { crowd = {}, held = {}, plain, samples }: Shown<I>
) => {
  assert.deepEqual(
    await unshownFields({
      contract,
      crowd,
      held,
      lineOf: async (input) => await lineOf(describe, input),
      plain,
      samples,
    }),
    []
  );
};

const inDatabase = {
  account: "work",
  database: "app-db",
  organization: "acme",
};
const creating = { ...inDatabase, name: "fix-index" };
const deleting = { ...inDatabase, branch: "fix-index", production: false };

test("an approved branch is made with only the fields that were given", async () => {
  const { result, sent } = await asked(createBranch, creating);
  assert.deepEqual(sent.map(wentTo), [`POST ${BRANCHES}`]);
  assert.deepEqual(sent[0]?.body, { name: "fix-index" });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.name, "fix-index");
});

test("an approved deletion looks at the branch first and hands back its name", async () => {
  const { result, sent } = await asked(deleteBranch, deleting);
  assert.deepEqual(sent.map(wentTo), [
    `GET ${BRANCHES}/fix-index`,
    `DELETE ${BRANCHES}/fix-index`,
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { branch: "fix-index" });
});

test("nothing is made or deleted without the approval, nor a branch that is not what was approved", async () => {
  const held = await Promise.all([
    asked(createBranch, creating, false),
    asked(deleteBranch, deleting, false),
  ]);
  for (const { result, sent } of held) {
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "NeedsPersonApproval");
    assert.deepEqual(sent, []);
  }
  const other = await asked(deleteBranch, { ...deleting, production: true });
  assert.ok(
    other.result._tag === "Failure" &&
      other.result.failure instanceof NotAsApproved
  );
  assert.ok(other.sent.every(({ method }) => method === "GET"));
});

test("the lines name the branch, its database and every field", async () => {
  assert.equal(
    await lineOf(describeCreateBranch, creating),
    'Create the branch "fix-index" of the PlanetScale database "app-db" of "acme", from its default branch. PlanetScale may bill it until it is deleted. As account "work"'
  );
  assert.equal(
    await lineOf(describeDeleteBranch, { ...deleting, production: true }),
    'Delete the PRODUCTION branch "fix-index" of the PlanetScale database "app-db" of "acme" for good, with its data and access to its backups, for everyone who uses it. As account "work"'
  );
  const others = [
    { account: "home" },
    { database: "shop-db" },
    { organization: "other" },
  ];
  await showsEach(createBranch, describeCreateBranch, {
    plain: creating,
    samples: [
      ...others,
      { name: "other" },
      { parent_branch: "main" },
      { region: "us-east" },
    ],
  });
  await showsEach(deleteBranch, describeDeleteBranch, {
    plain: deleting,
    samples: [...others, { branch: "other" }, { production: true }],
  });
});

test("a field it does not take is refused by its name, before anyone is asked", async () => {
  const { run, sent } = withConnect(functions, answer);
  const loose = defineFunction({ ...deleteBranch, input: Schema.Unknown });
  const result = await run(call(loose, { ...deleting, colour: "red" }));
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /takes no field colour/u);
  assert.deepEqual(sent, []);
});
