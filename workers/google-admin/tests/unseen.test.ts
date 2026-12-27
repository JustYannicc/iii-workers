// A name in the line a person approves: two that differ only in what nobody sees read differently.
import assert from "node:assert/strict";

import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { call, serve, testLayer } from "iii-effect";
import { saidRaw, sameToThePerson } from "person-approval/testing";
import { test } from "vitest";

import { describeDeleteGroup } from "../src/groups.ts";
import { deleteGroupLine } from "../src/lines/groups.ts";
import { served } from "../src/served.ts";
import { describing } from "../src/takes.ts";
import { untyped } from "./approvals.ts";
import { devices } from "./cases/devices.ts";
import { neverCases } from "./cases/never.ts";
import { people } from "./cases/people.ts";
import { workspace } from "./cases/workspace.ts";

const isLine = Schema.is(Schema.Struct({ summary: Schema.String }));

const engine = serve(describing(describeDeleteGroup, deleteGroupLine)).pipe(
  Layer.provideMerge(testLayer())
);
const lineOf = async (group_name_now: string) =>
  await Effect.runPromise(
    call(describeDeleteGroup, {
      arguments: {
        direct_members_now: 2,
        group: "sales@example.com",
        group_name_now,
      },
    }).pipe(
      Effect.map(({ summary }) => summary),
      Effect.provide(engine)
    )
  );

test("two names of a group that differ in one character read differently", async () => {
  assert.deepEqual(await sameToThePerson(lineOf), []);
});

test("every line writes out what a call puts into it", async () => {
  const worker = ManagedRuntime.make(
    served.pipe(Layer.provideMerge(testLayer()))
  );
  const cases = [...people, ...workspace, ...devices, ...neverCases].filter(
    ({ contract }) => contract.approvalDescribe !== undefined
  );
  const { problems, untried } = await saidRaw({
    calls: Object.fromEntries(
      cases.map(({ contract, input }) => [contract.id, [input]])
    ),
    lineOf: async (describe, given) =>
      await worker.runPromise(
        call(untyped(describe), { arguments: given }).pipe(
          Effect.map((answer) => (isLine(answer) ? answer.summary : undefined)),
          Effect.orElseSucceed(constUndefined)
        )
      ),
    src: new URL("../src/", import.meta.url),
  });
  assert.deepEqual({ problems, untried }, { problems: [], untried: [] });
  await worker.dispose();
});
