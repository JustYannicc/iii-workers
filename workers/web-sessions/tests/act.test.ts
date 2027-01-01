// An act through the service kit, from the person’s decision to the click.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { NeedsPersonApproval, requirePersonApproval } from "person-approval";
import { engineInfo, GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import { register, run } from "../src/contracts.ts";
import { defineSite } from "../src/site.ts";
import { withWebSessions } from "../src/testing.ts";
import {
  account,
  build,
  club,
  id,
  input,
  pages,
  steps,
  write,
} from "./club.ts";

const checkIn = defineFunction({
  approvalDescribe: "club::check-in::describe",
  description: write,
  error: NeedsPersonApproval,
  id,
  input: Schema.Struct({}),
  onBehalf: "sends",
  output: Schema.Struct({
    first: Schema.String,
    second: Schema.String,
    rebuilt: Schema.String,
  }),
});

const checkInLive = implement(checkIn, () =>
  Effect.gen(function* enter() {
    const proof = yield* requirePersonApproval(checkIn);
    const intent = yield* club.approvedWrite(proof, input).pipe(Effect.orDie);
    assert.deepEqual(intent.approval.arguments, proof.arguments);
    assert.deepEqual(intent.approval.shows, {});
    const first = yield* club.run({ intent, steps }).pipe(Effect.orDie);
    const second = yield* club
      .run({ intent, steps })
      .pipe(Effect.flip, Effect.orDie);
    const rebuilt = yield* club
      .approvedWrite(proof, input)
      .pipe(Effect.flip, Effect.orDie);
    return { first: first.account, second: second._tag, rebuilt: rebuilt._tag };
  })
);

test("one allow for an empty call clicks once and cannot build a second act", async ({
  onTestFinished,
}) => {
  const gate = new GateStandIn();
  const h = await withWebSessions(club, pages("  Check   in  "), {
    functions: serve(checkInLive, gate.consume, engineInfo(true)),
  });
  onTestFinished(h.close);
  const enter = async () =>
    await h.run(call(checkIn, {}, { metadata: { __harness_session: "s_1" } }), {
      caller: "harness",
    });
  const denied = await enter();
  assert.ok(
    denied._tag === "Failure" && denied.failure._tag === "NeedsPersonApproval"
  );
  assert.equal(h.seen.length, 0);
  gate.allow(checkIn, {}, "s_1");
  const done = await enter();
  assert.deepEqual(gate.asked, [{}, {}]);
  assert.ok(done._tag === "Success", String(done));
  assert.deepEqual(done.success, {
    first: account,
    second: "NotAllowed",
    rebuilt: "NotAllowed",
  });
  assert.equal(h.seen.filter((r) => r.method === "POST").length, 1);
});

test("a preview stops and a physical act can click the same button", async ({
  onTestFinished,
}) => {
  const h = await withWebSessions(club, pages());
  onTestFinished(h.close);
  const shown = await h.run(club.run({ intent: { write }, steps }));
  assert.ok(shown._tag === "Success");
  assert.equal(shown.success.stopped, "preview");
  assert.deepEqual(shown.success.results.button, { label: "Check-in" });
  assert.ok(h.seen.every((r) => r.method === "GET"));
  const result = await h.run(
    build(input, "acts_physically").pipe(
      Effect.flatMap((intent) => club.run({ intent, steps }))
    )
  );
  assert.ok(result._tag === "Success", String(result));
  assert.equal(h.seen.filter((r) => r.method === "POST").length, 1);
});

for (const [why, label, name, change] of [
  ["another function's button", "Check-out", "Blue", false],
  ["different case", "check-in", "Blue", false],
  ["only a prefix", "Check-in now", "Blue", false],
  ["a different account", "Check-in", "Blue Two", false],
  ["words changed between preview and click", "Check-in", "Blue", true],
] as const) {
  test(`nothing clicked for ${why}`, async ({ onTestFinished }) => {
    const h = await withWebSessions(club, pages(label, name), {
      pageChanges: (reads, page) => {
        if (change && reads === 2) {
          page.set("#enter", "Check-out");
        }
      },
    });
    onTestFinished(h.close);
    const result = await h.run(
      build().pipe(Effect.flatMap((intent) => club.run({ intent, steps })))
    );
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "NotAsAgreed",
      String(result)
    );
    const buttonStep = change ? 4 : 3;
    assert.equal(result.failure.step, name === "Blue" ? buttonStep : 2);
    assert.ok(h.seen.every((r) => r.method === "GET"));
  });
}

test("a caller's own spellings or a missing digest never replace the registered list", async ({
  onTestFinished,
}) => {
  const h = await withWebSessions(club, pages("Check-out"));
  onTestFinished(h.close);
  const lie = await h.run(
    build(input, "sends", id, { [id]: ["Check-out"] }).pipe(
      Effect.flatMap((intent) => club.run({ intent, steps }))
    )
  );
  assert.ok(lie._tag === "Failure" && lie.failure._tag === "NotAllowed");
  const { approval } = await Effect.runPromise(build());
  const { act_digest: _digest, ...bare } = approval;
  const missing = await h.run(
    call(run, { intent: { approval: bare, write }, site: club.site.id, steps })
  );
  assert.ok(
    missing._tag === "Failure" && missing.failure._tag === "NotAllowed"
  );
  const swapped = {
    ...approval,
    contract: { ...approval.contract, id: "club::check-out" },
  };
  const other = await h.run(
    call(run, {
      intent: { approval: swapped, write },
      site: club.site.id,
      steps,
    })
  );
  assert.ok(other._tag === "Failure" && other.failure._tag === "NotAllowed");
  assert.equal(h.tabs.count, 0);
});

test("changing even a second spelling after the preview invalidates the approval", async ({
  onTestFinished,
}) => {
  const h = await withWebSessions(club, pages());
  onTestFinished(h.close);
  const shown = await h.run(club.run({ intent: { write }, steps }));
  assert.ok(shown._tag === "Success");
  const intent = await Effect.runPromise(build());
  const changed = defineSite({ ...club.site, acts: { [id]: ["Check-in"] } });
  const next = await withWebSessions(changed, pages());
  onTestFinished(next.close);
  const result = await next.run(club.run({ intent, steps }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "NotAllowed");
  assert.equal(next.tabs.count, 0);
});

test("registration changes during the run stop the click too", async ({
  onTestFinished,
}) => {
  let read = false;
  let changed = false;
  const h = await withWebSessions(club, pages(), {
    pageChanges: (reads) => {
      read = reads >= 2;
    },
    beforeProbe: async (url): Promise<undefined> => {
      if (read && !changed) {
        const result = await h.run(
          call(register, {
            ...club.site,
            acts: { [id]: ["Check-in"] },
            contract: 8,
            origins: [url.origin],
          })
        );
        changed = result._tag === "Success";
      }
    },
  });
  onTestFinished(h.close);
  const result = await h.run(
    build().pipe(Effect.flatMap((intent) => club.run({ intent, steps })))
  );
  assert.ok(changed);
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "NotAllowed",
    String(result)
  );
  assert.ok(h.seen.every((r) => r.method === "GET"));
});

test("even a listed spelling cannot replace the one read before the nonce was spent", async ({
  onTestFinished,
}) => {
  const h = await withWebSessions(club, pages(), {
    pageChanges: (reads, page) => {
      if (reads === 3) {
        page.set("#enter", "Check in");
      }
    },
  });
  onTestFinished(h.close);
  const result = await h.run(
    build().pipe(Effect.flatMap((intent) => club.run({ intent, steps })))
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "PageChanged",
    String(result)
  );
  assert.match(result.failure.expected, /used up/u);
  assert.ok(h.seen.every((r) => r.method === "GET"));
});

test("conflicting matches cannot hide the words of a different button", async ({
  onTestFinished,
}) => {
  const desk = pages();
  const h = await withWebSessions(club, {
    ...desk,
    "/desk": `${desk["/desk"]}<button id="enter">Check-out</button>`,
  });
  onTestFinished(h.close);
  const result = await h.run(
    build().pipe(Effect.flatMap((intent) => club.run({ intent, steps })))
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "PageChanged",
    String(result)
  );
  assert.ok(h.seen.every((r) => r.method === "GET"));
});
