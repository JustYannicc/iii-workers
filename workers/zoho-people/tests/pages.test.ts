import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, implement, serve } from "iii-effect";
import { test } from "vitest";
import { run as webRun } from "web-sessions/contracts";
import { withWebSessions } from "web-sessions/testing";

import {
  checkIn,
  checkOut,
  readPage,
  ServiceRefused,
  WebSignInRequired,
} from "../src/contracts.ts";
import { website } from "../src/site.ts";
import { fromSession, gated, gateLayer, once } from "./gate.ts";
import { standIn, zoho } from "./stand-in.ts";

const refused = zoho({ response: { errors: { code: 7038 }, status: 1 } });
const home = "https://people.zoho.eu";
const path = "/sample/zp";
const member = "ada@example.com";
const dashboard = (button: string, who: string) =>
  `<title>People</title><span class="account-email">${who}</span><main>Hours</main><form method="post" action="/punch"><button class="attendance-check">${button}</button></form>`;

interface Page {
  readonly who?: string;
  readonly before?: string;
  readonly after?: string;
  readonly signedOut?: boolean;
  readonly linked?: boolean;
}

// Join the two packages' test engines at their public run contract. The site, approval
// and click all run through web-sessions' own functions.
const open = async (page: Page = {}) => {
  let loads = 0;
  const h = await withWebSessions(
    website,
    {
      [`${home}/`]: { redirect: path },
      [home + path]: () => {
        loads += 1;
        return page.signedOut === true && loads === 2
          ? '<input type="password">'
          : dashboard(page.before ?? "Check-in", page.who ?? member);
      },
      [`POST ${home}/punch`]: () =>
        dashboard(page.after ?? "Check-out", member),
    },
    {
      accounts: [],
      worker: "zoho-people",
      owners: { "zoho-people-web": "zoho-people" },
    }
  );
  await h.connect("linked", { origins: [home] });
  const runs: (typeof webRun.input.Type)[] = [];
  const bridge = serve(
    implement(webRun, (input) =>
      Effect.gen(function* forward() {
        runs.push(input);
        const answer = yield* Effect.promise(
          async () => await h.run(call(webRun, input))
        );
        return answer._tag === "Success"
          ? answer.success
          : yield* Effect.fail(answer.failure);
      })
    )
  );
  const api = standIn(refused, {
    caller: "harness",
    others: Layer.merge(gateLayer, bridge),
    websites: page.linked === false ? {} : { "zoho-people-web": "linked" },
  });
  return {
    ...h,
    ...api,
    runs,
    clicks: () => h.seen.filter((r) => r.method === "POST").length,
  };
};

test("a read uses the linked account at its own data centre and returns no address", async ({
  onTestFinished,
}) => {
  const h = await open();
  onTestFinished(h.close);
  const read = await h.run(
    call(readPage, { page: "attendance/entry/summary-mode:list" })
  );
  assert.ok(read._tag === "Success", JSON.stringify(read));
  assert.deepEqual(read.success, { title: "People", text: "Hours" });
  assert.equal(h.runs[0]?.intent, "read");
  assert.equal(h.runs[0]?.account, "linked");
  assert.equal(h.runs[0]?.origin, home);
  assert.equal(h.clicks(), 0);
});
test("a matching account name cannot replace a missing link", async ({
  onTestFinished,
}) => {
  const h = await open({ linked: false });
  onTestFinished(h.close);
  const read = await h.run(call(readPage, { page: "home/dashboard" }));
  assert.ok(
    read._tag === "Failure" && read.failure instanceof WebSignInRequired
  );
  assert.match(read.failure.message, /Connections.*Browser/u);
  assert.equal(h.seen.length, 0);
});
test("an undeclared view is refused without repeating it", async ({
  onTestFinished,
}) => {
  const h = await open();
  onTestFinished(h.close);
  const read = await h.run(call(readPage, { page: "orders/submit" }));
  assert.ok(read._tag === "Failure");
  assert.match(read.failure.message, /home\/dashboard/u);
  assert.doesNotMatch(read.failure.message, /orders/u);
  assert.equal(h.seen.length, 0);
});
for (const [reason, option] of [
  ["a longer account name", { who: `${member}.invalid` }],
  ["the opposite button", { before: "Check-out" }],
  ["a partial match", { before: "Check-in now" }],
  ["sign-out during navigation", { signedOut: true }],
] as const) {
  test(`check-in refuses ${reason} before the click`, async ({
    onTestFinished,
  }) => {
    const h = await open(option);
    onTestFinished(h.close);
    const result = await h.run(once(checkIn, {}));
    assert.ok(result._tag === "Failure");
    assert.equal(h.runs.length, 1);
    assert.equal(
      result.failure._tag,
      "signedOut" in option ? "WebSignInRequired" : "BrowserUnavailable"
    );
    assert.doesNotMatch(JSON.stringify(result.failure), /sample|example\.com/u);
    assert.equal(h.clicks(), 0);
    if ("signedOut" in option) {
      assert.equal(h.seen.filter((r) => r.path === path).length, 2);
    }
  });
}
for (const [fn, before, after] of [
  [checkIn, "Check-in", "Check-out"],
  [checkOut, "Check-out", "Check-in"],
] as const) {
  test(`${before} needs one approval for one click and checks the other button`, async ({
    onTestFinished,
  }) => {
    const h = await open({ before, after });
    onTestFinished(h.close);
    const input = { note: "Delayed" };
    const denied = await h.run(call(fn, input));
    assert.ok(
      denied._tag === "Failure" && denied.failure._tag === "NeedsPersonApproval"
    );
    assert.equal(h.sent.length, 0);
    const result = await h.run(once(fn, input));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, { ok: true, note_left_out: true });
    const replay = await h.run(call(fn, input, fromSession));
    assert.ok(
      replay._tag === "Failure" && replay.failure._tag === "NeedsPersonApproval"
    );
    assert.equal(h.clicks(), 1);
    assert.equal(h.sent.length, 1);
    const [run] = h.runs;
    assert.ok(run && run.intent !== "read");
    const preview = run.steps.findIndex((step) => step.do === "preview");
    assert.deepEqual(run.steps[preview - 1], {
      do: "expect",
      css: ".account-email",
      text: member,
      equals: true,
    });
    assert.deepEqual(run.intent.approval?.shows, {});
    assert.deepEqual(run.intent.approval?.arguments, input);
  });
}
test("a check-in whose button never changes may have happened", async ({
  onTestFinished,
}) => {
  const h = await open({ after: "Check-in" });
  onTestFinished(h.close);
  const result = await h.run(once(checkIn, {}));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "MaybeDone");
  assert.equal(h.clicks(), 1);
});
test("the API alone handles success and refusals unrelated to permissions", async () => {
  const direct = standIn(zoho({ status: "success" }), gated);
  const ok = await direct.run(once(checkIn, {}));
  assert.ok(ok._tag === "Success");
  assert.equal(direct.sent[0]?.path, "/api/v3/attendance/entries/in");
  const blocked = standIn(
    zoho({ response: { errors: { code: 8008 }, status: 1 } }),
    gated
  );
  const answer = await blocked.run(once(checkIn, {}));
  assert.ok(
    answer._tag === "Failure" && answer.failure instanceof ServiceRefused
  );
});
