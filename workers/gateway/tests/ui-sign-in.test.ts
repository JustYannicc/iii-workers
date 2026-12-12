// The sign-in flow the page walks a person through, as plain state.
import assert from "node:assert/strict";
import { test } from "node:test";

import { sampleList } from "../ui/fixtures/sample.ts";
import {
  AUTO_CHECK_MS,
  AUTO_CHECKS,
  addressProblem,
  idle,
  nextCheckIn,
  pendingState,
  signInAnnouncement,
  signInStep,
} from "../ui/src/sign-in-flow.ts";
import type { SignInEvent, SignInFlow } from "../ui/src/sign-in-flow.ts";
import { NOT_LISTED_YET, signedInDetail } from "../ui/src/signed-in.ts";

const walk = (...events: SignInEvent[]) => {
  let flow: SignInFlow = idle;
  for (const event of events) {
    flow = signInStep(flow, event);
  }
  return flow;
};
const name = (provider: string) => provider;
const STARTED = {
  provider: "claude",
  state: "st-1",
  url: "https://example.com/oauth/authorize",
};

await test("start, paste the address, finish, and the proxy says ok", () => {
  const open = walk(
    { provider: "claude", type: "start" },
    { started: STARTED, type: "started" },
    {
      type: "address",
      value: "http://localhost:54545/callback?code=c&state=st-1",
    }
  );
  assert.equal(open.phase, "open");
  assert.equal(pendingState(open), "st-1");
  const finishing = signInStep(open, { type: "finish" });
  assert.equal(finishing.phase === "open" && finishing.busy, true);
  assert.deepEqual(
    signInStep(finishing, { progress: { status: "ok" }, type: "progress" }),
    {
      phase: "done",
      provider: "claude",
    }
  );
});

await test("while the proxy says wait, the page asks again every few seconds, then stops", () => {
  let flow = walk(
    { provider: "codex", type: "start" },
    { started: { ...STARTED, provider: "codex" }, type: "started" },
    { type: "finish" },
    { progress: { status: "wait" }, type: "progress" }
  );
  assert.equal(flow.phase, "waiting");
  assert.equal(nextCheckIn(flow), AUTO_CHECK_MS);
  assert.ok(AUTO_CHECK_MS >= 2000);
  assert.equal(nextCheckIn(signInStep(flow, { type: "check" })), null);
  for (let check = 0; check < AUTO_CHECKS; check += 1) {
    flow = signInStep(signInStep(flow, { type: "check" }), {
      progress: { status: "wait" },
      type: "progress",
    });
  }
  assert.equal(nextCheckIn(flow), null);
  const failed = signInStep(flow, {
    progress: { error: "state expired", status: "error" },
    type: "progress",
  });
  assert.deepEqual(failed, {
    message: "state expired",
    phase: "failed",
    provider: "codex",
  });
  assert.equal(nextCheckIn(failed), null);
  assert.equal(pendingState(failed), null);
});

await test("a refused call keeps the flow where it was, with the message beside the action", () => {
  const open = walk(
    { provider: "claude", type: "start" },
    { started: STARTED, type: "started" },
    { type: "finish" }
  );
  const refused = signInStep(open, {
    message: "SignInRefused: bad code",
    type: "call-failed",
  });
  assert.equal(refused.phase, "open");
  assert.equal(
    refused.phase === "open" && refused.error,
    "SignInRefused: bad code"
  );
  assert.equal(refused.phase === "open" && refused.busy, false);
  const notStarted = walk(
    { provider: "xai", type: "start" },
    { message: "unreachable", type: "call-failed" }
  );
  assert.deepEqual(notStarted, {
    message: "unreachable",
    phase: "failed",
    provider: "xai",
  });
});

await test("closing drops the flow, and an answer that arrives after closing changes nothing", () => {
  const closed = walk({ provider: "claude", type: "start" }, { type: "close" });
  assert.equal(signInStep(closed, { started: STARTED, type: "started" }), idle);
  assert.equal(
    signInStep(closed, { progress: { status: "ok" }, type: "progress" }),
    idle
  );
});

await test("a pasted address is checked before it is sent", () => {
  assert.equal(
    addressProblem("http://localhost:54545/callback?code=abc&state=st-1"),
    null
  );
  assert.equal(
    addressProblem("  http://localhost:1455/auth/callback?code=x  "),
    null
  );
  assert.match(addressProblem("") ?? "", /Paste/u);
  assert.match(addressProblem("localhost callback") ?? "", /web address/u);
  assert.match(
    addressProblem("http://localhost:54545/") ?? "",
    /no sign-in code/u
  );
});

await test("a device-flow start waits on its own, showing the code, with nothing to paste", () => {
  const flow = walk(
    { provider: "xai", type: "start" },
    {
      started: {
        flow: "device",
        provider: "xai",
        state: "st-d",
        url: "https://example.com/device",
        userCode: "WXYZ",
      },
      type: "started",
    }
  );
  assert.equal(flow.phase, "waiting");
  assert.deepEqual(flow.phase === "waiting" && flow.device, {
    userCode: "WXYZ",
  });
  assert.equal(nextCheckIn(flow), AUTO_CHECK_MS);
  assert.equal(pendingState(flow), "st-d");
  assert.deepEqual(signInAnnouncement(flow, name), {
    text: "Open the sign-in page and enter the code W X Y Z.",
    urgency: "polite",
  });
});

await test("failures are announced urgently, progress politely, repeated checks not at all", () => {
  assert.equal(signInAnnouncement(idle, name), null);
  assert.deepEqual(
    signInAnnouncement(
      { message: "refused", phase: "failed", provider: "claude" },
      name
    ),
    {
      text: "refused",
      urgency: "assertive",
    }
  );
  const waiting = walk(
    { provider: "claude", type: "start" },
    { started: STARTED, type: "started" },
    { type: "finish" },
    { progress: { status: "wait" }, type: "progress" },
    { type: "check" },
    { progress: { status: "wait" }, type: "progress" }
  );
  assert.equal(signInAnnouncement(waiting, name), null);
});

await test("an open redirect flow checks the status too: the proxy may take the browser's callback itself", () => {
  const open = walk(
    { provider: "claude", type: "start" },
    { started: STARTED, type: "started" }
  );
  assert.equal(nextCheckIn(open), AUTO_CHECK_MS);
  const polling = signInStep(open, { type: "poll" });
  assert.equal(nextCheckIn(polling), null);
  const stillOpen = signInStep(polling, {
    progress: { status: "wait" },
    type: "polled",
  });
  assert.equal(stillOpen.phase === "open" && stillOpen.checks, 1);
  assert.equal(nextCheckIn(stillOpen), AUTO_CHECK_MS);
  const readFailed = signInStep(signInStep(stillOpen, { type: "poll" }), {
    progress: null,
    type: "polled",
  });
  assert.equal(readFailed.phase, "open");
  assert.deepEqual(
    signInStep(polling, { progress: { status: "ok" }, type: "polled" }),
    {
      phase: "done",
      provider: "claude",
    }
  );
  assert.equal(
    signInStep(polling, {
      progress: { error: "expired", status: "error" },
      type: "polled",
    }).phase,
    "failed"
  );
  // While a finish is on its way, only its own answer may fail the flow.
  const finishing = signInStep(open, { type: "finish" });
  const busy = signInStep(finishing, {
    progress: { error: "expired", status: "error" },
    type: "polled",
  });
  assert.equal(busy.phase, "open");
  let tired: SignInFlow = open;
  for (let poll = 0; poll < AUTO_CHECKS; poll += 1) {
    tired = signInStep(signInStep(tired, { type: "poll" }), {
      progress: { status: "wait" },
      type: "polled",
    });
  }
  assert.equal(nextCheckIn(tired), null);
});

await test("after a sign-in the page says the account is listed only when a new one is", () => {
  const [work] = sampleList.accounts;
  assert.ok(work);
  const before = new Set(sampleList.accounts.map((account) => account.index));
  assert.equal(
    signedInDetail("claude", before, sampleList.accounts),
    NOT_LISTED_YET
  );
  assert.equal(
    signedInDetail("claude", null, sampleList.accounts),
    NOT_LISTED_YET
  );
  const added = [
    ...sampleList.accounts,
    { ...work, index: "ffffff9999999999", label: "claude-new" },
  ];
  assert.equal(
    signedInDetail("claude", before, added),
    "The account is in Anthropic's list above."
  );
  assert.equal(signedInDetail("codex", before, added), NOT_LISTED_YET);
});
